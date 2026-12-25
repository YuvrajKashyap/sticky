-- Repeating-task lifecycle: deleting, turning Repeat off, changing a schedule,
-- moving between lists and undoing any of them, each in one transaction.

-- A routine row can only be reassigned as part of deleting its list, and
-- deleting several lists (or the whole account) in one statement passes through
-- states where a day briefly outlives its routine. Check the link at commit.
alter table sticky.tasks drop constraint tasks_routine_id_fkey;
alter table sticky.tasks add constraint tasks_routine_id_fkey
  foreign key (routine_id) references sticky.routine_templates(id) deferrable initially deferred;

alter table sticky.routine_templates
  -- Days the owner removed. Reconciliation must never recreate them.
  add column excluded_dates date[] not null default '{}',
  -- The one-off left behind when Repeat was turned off, so undo can relink it.
  add column detached_task_id uuid,
  add column detached_date date;

create table sticky.deleted_snapshots (
  id uuid primary key,
  user_id uuid not null references sticky.users(id) on delete cascade,
  kind text not null check (kind in ('task','occurrence','routine','completed','list')),
  payload jsonb not null,
  created_at timestamptz not null default now(),
  restored_at timestamptz
);
create index deleted_snapshots_user_idx on sticky.deleted_snapshots(user_id);
create index deleted_snapshots_created_idx on sticky.deleted_snapshots(created_at);
alter table sticky.deleted_snapshots enable row level security;
-- Server-only: the web app reaches it through the undo commands below.
revoke all on sticky.deleted_snapshots from public, anon, authenticated;
grant all on sticky.deleted_snapshots to service_role;

create or replace function sticky.reconcile_routine_occurrences(p_request_user_id uuid, p_now timestamptz default now(), p_routine_id uuid default null)
returns integer language plpgsql security invoker set search_path = '' as $$
declare r sticky.routine_templates; d date; today date; inserted integer; total integer := 0; latest_id uuid;
begin
  if ((select auth.uid()) is not null and (select auth.uid()) <> p_request_user_id)
    or ((select auth.uid()) is null and coalesce((select auth.role()),'') <> 'service_role')
    or not sticky.is_active_user(p_request_user_id) then raise exception 'Access denied' using errcode = '42501'; end if;
  for r in select * from sticky.routine_templates where user_id = p_request_user_id and (p_routine_id is null or id = p_routine_id) order by id for update loop
    today := (p_now at time zone (r.schedule->>'timezone'))::date;
    -- Each row retains its original timezone even when the template changes.
    update sticky.tasks set occurrence_status = 'not_completed'
      where user_id = p_request_user_id and routine_id = r.id and occurrence_status = 'pending'
        and not is_completed and scheduled_date < (p_now at time zone timezone)::date;
    -- A stopped routine keeps its place, so undoing the stop resumes from there.
    continue when r.retired;
    d := r.scan_from;
    while d <= today loop
      if not (r.schedule->>'paused')::boolean
         and not (d = any(r.excluded_dates))
         and sticky.routine_scheduled_on(r.schedule, d)
         and (r.schedule->>'end_type' <> 'after_count' or r.generated_count < (r.schedule->>'occurrence_count')::integer) then
        insert into sticky.tasks(user_id,list_id,title,details,color,due_date,due_time,timezone,sort_order,routine_id,scheduled_date,occurrence_status)
        values(r.user_id,r.list_id,r.template->>'title',coalesce(r.template->>'details',''),r.template->>'color',d,
          (r.template->>'due_time')::time,r.schedule->>'timezone',coalesce((r.template->>'sort_order')::integer,1000),r.id,d,
          case when d < today then 'not_completed' else 'pending' end)
        on conflict (routine_id,scheduled_date) where routine_id is not null do update
          set occurrence_status = excluded.occurrence_status, title = excluded.title,
            details = excluded.details, color = excluded.color, list_id = excluded.list_id,
            due_date = excluded.due_date, due_time = excluded.due_time, timezone = excluded.timezone
          where sticky.tasks.occurrence_status = 'not_scheduled';
        get diagnostics inserted = row_count;
        total := total + inserted;
        r.generated_count := r.generated_count + inserted;
      end if;
      d := d + 1;
    end loop;
    update sticky.routine_templates set scan_from = greatest(scan_from, today + 1), generated_count = r.generated_count,
      excluded_dates = array(select x from unnest(excluded_dates) x where x >= today)
      where id = r.id;
    -- Compatibility pointer only; the schedule and template no longer live on
    -- this task. Prefer the visible day over hidden or finished ones.
    select id into latest_id from sticky.tasks where routine_id = r.id and user_id = r.user_id
      order by (occurrence_status = 'pending') desc, scheduled_date desc limit 1;
    if latest_id is not null and pg_trigger_depth() = 0 then update sticky.task_recurrence_rules set task_id = latest_id where id = r.id and task_id <> latest_id; end if;
  end loop;
  return total;
end $$;

-- Put the routine's next day on the board, on or after p_from. An existing
-- upcoming row keeps its id; otherwise the template creates one. Returns the
-- chosen date, or null when the schedule has no further day.
create function sticky.place_next_occurrence(p_routine_id uuid, p_from date, p_task_id uuid default null)
returns date language plpgsql security invoker set search_path = '' as $$
declare r sticky.routine_templates; d date;
begin
  select * into strict r from sticky.routine_templates where id = p_routine_id for update;
  if r.schedule->>'end_type' = 'after_count' and r.generated_count >= (r.schedule->>'occurrence_count')::integer then return null; end if;
  d := greatest(p_from, (r.schedule->>'starts_on')::date);
  while not sticky.routine_scheduled_on(r.schedule, d) or d = any(r.excluded_dates)
    or exists (select 1 from sticky.tasks where routine_id = r.id and scheduled_date = d
      and occurrence_status <> 'not_scheduled' and id is distinct from p_task_id) loop
    if d > p_from + 146100 or (r.schedule->>'end_type' = 'on_date' and d >= (r.schedule->>'end_date')::date) then return null; end if;
    d := d + 1;
  end loop;
  if p_task_id is null then
    insert into sticky.tasks(user_id,list_id,title,details,color,due_date,due_time,timezone,sort_order,routine_id,scheduled_date,occurrence_status)
    values(r.user_id,r.list_id,r.template->>'title',coalesce(r.template->>'details',''),r.template->>'color',d,
      (r.template->>'due_time')::time,r.schedule->>'timezone',coalesce((r.template->>'sort_order')::integer,1000),r.id,d,'pending')
    on conflict (routine_id,scheduled_date) where routine_id is not null do update
      set occurrence_status = 'pending', title = excluded.title, details = excluded.details, color = excluded.color,
        list_id = excluded.list_id, due_date = excluded.due_date, due_time = excluded.due_time, timezone = excluded.timezone;
  else
    delete from sticky.tasks where routine_id = r.id and scheduled_date = d and id <> p_task_id;
    update sticky.tasks set scheduled_date = d, due_date = d, occurrence_status = 'pending', timezone = r.schedule->>'timezone'
      where id = p_task_id;
  end if;
  update sticky.routine_templates set scan_from = d + 1, generated_count = generated_count + 1,
    excluded_dates = array_remove(excluded_dates, d) where id = r.id;
  return d;
end $$;

-- Security definer because deleting an account runs these triggers as Supabase's
-- Auth role, which cannot read this schema. Triggers cannot be called directly.
create or replace function sticky.sync_routine_template() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  t sticky.tasks; tpl sticky.routine_templates; today date; first_date date; cancelled integer; s jsonb;
  kept uuid; kept_status text; resumed boolean; starts_later boolean; next_count integer; next_scan date;
begin
  -- restore_deleted puts back exact rows and must not start a new schedule.
  if coalesce(current_setting('sticky.restoring', true), '') = 'on' then return coalesce(new, old); end if;

  if tg_op = 'DELETE' then
    -- Repeat off. Cascades and "stop repeating" handle their own rows.
    -- Deleting the whole account also arrives here; there is nothing to keep.
    if pg_trigger_depth() = 1 and exists (select 1 from sticky.users where id = old.user_id) then
      select * into tpl from sticky.routine_templates where id = old.id;
      if not found or tpl.retired then return old; end if;
      if coalesce((select auth.role()),'') = 'service_role' and sticky.is_active_user(old.user_id) then
        perform sticky.reconcile_routine_occurrences(old.user_id, now(), old.id);
      end if;
      -- The current day (or the hidden day of a paused routine) becomes an
      -- ordinary task with its date. Earlier days stay as history.
      select * into t from sticky.tasks where routine_id = old.id and not is_completed
        and ((occurrence_status = 'pending' and scheduled_date >= (now() at time zone timezone)::date)
          or (old.paused and occurrence_status = 'not_scheduled'))
        order by (id = old.task_id) desc, (occurrence_status = 'pending') desc, scheduled_date limit 1;
      update sticky.routine_templates set retired = true, detached_task_id = t.id, detached_date = t.scheduled_date where id = old.id;
      update sticky.tasks set routine_id = null, scheduled_date = null, occurrence_status = null where id = t.id;
      update sticky.tasks set occurrence_status = 'not_scheduled' where routine_id = old.id
        and occurrence_status = 'pending' and scheduled_date >= (now() at time zone timezone)::date;
    end if;
    return old;
  end if;

  s := to_jsonb(new) - 'task_id' - 'updated_at';
  if tg_op = 'UPDATE' and s = to_jsonb(old) - 'task_id' - 'updated_at' then return new; end if;
  today := (now() at time zone new.timezone)::date;

  if tg_op = 'INSERT' then
    select * into tpl from sticky.routine_templates where id = new.id and user_id = new.user_id for update;
    if found then
      -- The same rule came back (undo of Repeat off, or repeating again).
      select * into t from sticky.tasks where id = tpl.detached_task_id and user_id = new.user_id and routine_id is null;
      if found then
        delete from sticky.tasks where routine_id = new.id and scheduled_date = tpl.detached_date and occurrence_status = 'not_scheduled';
        update sticky.tasks set routine_id = new.id, scheduled_date = tpl.detached_date, due_date = tpl.detached_date,
          occurrence_status = case when is_completed then 'completed' when new.paused then 'not_scheduled' else 'pending' end
          where id = t.id;
        update sticky.routine_templates set list_id = t.list_id, template = template
          || jsonb_build_object('title',t.title,'details',t.details,'color',t.color,'due_time',t.due_time) where id = new.id;
      end if;
      update sticky.routine_templates set retired = false, schedule = to_jsonb(new), scan_from = greatest(scan_from, today),
        detached_task_id = null, detached_date = null where id = new.id;
      insert into sticky.routine_schedule_versions(routine_id,user_id,schedule) values(new.id,new.user_id,to_jsonb(new));
      perform sticky.reconcile_routine_occurrences(new.user_id,now(),new.id);
      if not new.paused and not exists (select 1 from sticky.tasks where routine_id = new.id and scheduled_date >= today and occurrence_status <> 'not_scheduled') then
        perform sticky.place_next_occurrence(new.id, today);
      end if;
      return new;
    end if;
    select * into strict t from sticky.tasks where id = new.task_id and user_id = new.user_id;
    if t.routine_id is not null and exists (select 1 from sticky.task_recurrence_rules where id = t.routine_id) then
      raise exception 'This task already repeats.' using errcode = '22023';
    end if;
    first_date := greatest(coalesce(t.due_date,new.starts_on),new.starts_on);
    -- The first occurrence must itself satisfy weekday/month-day selections.
    while not sticky.routine_scheduled_on(to_jsonb(new),first_date) loop
      if first_date > new.starts_on + 146100 or (new.end_type = 'on_date' and first_date > new.end_date) then
        raise exception 'This recurrence has no scheduled date within its bounds.' using errcode = '22023';
      end if;
      first_date := first_date + 1;
    end loop;
    insert into sticky.routine_templates(id,user_id,list_id,template,schedule,tracking_since,scan_from,generated_count)
    values(new.id,new.user_id,t.list_id,to_jsonb(t),to_jsonb(new),today,greatest(today,first_date),
      case when new.paused or t.routine_id is not null then 0 else 1 end);
    if t.routine_id is not null then
      -- A recorded day of a stopped routine stays in that history.
      if not new.paused then perform sticky.place_next_occurrence(new.id, greatest(today, t.scheduled_date + 1)); end if;
    else
      update sticky.tasks set routine_id = new.id, scheduled_date = first_date, due_date = first_date,
        occurrence_status = case when is_completed then 'completed' when new.paused then 'not_scheduled' when first_date < today then 'unknown' else 'pending' end
        where id = new.task_id;
    end if;
    insert into sticky.routine_schedule_versions(routine_id,user_id,schedule) values(new.id,new.user_id,to_jsonb(new));
    return new;
  end if;

  perform sticky.reconcile_routine_occurrences(new.user_id, now(), new.id);
  select * into strict tpl from sticky.routine_templates where id = new.id for update;
  resumed := old.paused and not new.paused;
  starts_later := old.starts_on > today;
  if not new.paused then
    -- The upcoming day follows the new schedule and stays visible under its id.
    select id, occurrence_status into kept, kept_status from sticky.tasks
      where routine_id = new.id and not is_completed and scheduled_date >= today
        and ((occurrence_status = 'pending' and (scheduled_date > today or new.starts_on > today))
          or (resumed and occurrence_status = 'not_scheduled'))
      order by (occurrence_status = 'pending') desc, scheduled_date limit 1;
  end if;
  -- Pause hides the unchecked current day. Other upcoming allocations are
  -- released so they cannot consume a finite new count.
  update sticky.tasks set occurrence_status = 'not_scheduled'
    where routine_id = new.id and not is_completed and occurrence_status = 'pending'
      and ((new.paused and scheduled_date >= today) or scheduled_date > today or id = kept);
  get diagnostics cancelled = row_count;
  next_count := case when old.end_type is distinct from new.end_type or old.occurrence_count is distinct from new.occurrence_count
    then 0 else greatest(0, tpl.generated_count - cancelled) end;
  next_scan := case
    when new.paused then greatest(tpl.scan_from, today + 1)
    when resumed then today
    when starts_later then greatest(today, new.starts_on)
    else today + 1 end;
  update sticky.routine_templates set schedule = to_jsonb(new), retired = false, scan_from = next_scan, generated_count = next_count
    where id = new.id;
  insert into sticky.routine_schedule_versions(routine_id,user_id,schedule) values(new.id,new.user_id,to_jsonb(new));
  if new.paused then return new; end if;

  if kept is not null then
    perform sticky.place_next_occurrence(new.id, today, kept);
  elsif resumed or starts_later then
    perform sticky.reconcile_routine_occurrences(new.user_id,now(),new.id);
    if not exists (select 1 from sticky.tasks where routine_id = new.id and scheduled_date >= today and occurrence_status <> 'not_scheduled') then
      perform sticky.place_next_occurrence(new.id, today);
    end if;
  end if;
  return new;
end $$;

create or replace function sticky.sync_occurrence_completion() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if old.routine_id is not null and (new.routine_id is distinct from old.routine_id or new.scheduled_date is distinct from old.scheduled_date)
    -- Leaving the routine altogether turns the row into an ordinary task.
    and not (new.routine_id is null and new.scheduled_date is null and new.occurrence_status is null)
    -- An unrecorded upcoming day may follow its routine's new schedule.
    and not (new.routine_id = old.routine_id and not old.is_completed and old.occurrence_status in ('pending','not_scheduled')
      and least(old.scheduled_date, new.scheduled_date) >= (now() at time zone new.timezone)::date) then
    raise exception 'An occurrence identity cannot be changed; edit the future routine schedule instead.';
  end if;
  if new.routine_id is not null then
    if new.is_completed then new.occurrence_status := 'completed';
    elsif old.is_completed and new.occurrence_status is not distinct from old.occurrence_status then
      new.occurrence_status := case when new.scheduled_date < (now() at time zone new.timezone)::date then 'not_completed' else 'pending' end;
    end if;
  end if;
  return new;
end $$;

-- However a routine's day is removed (task, cleared pile, agent), it stays gone.
create function sticky.remember_removed_occurrence() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update sticky.routine_templates set excluded_dates = array_append(excluded_dates, old.scheduled_date)
    where id = old.routine_id and not (old.scheduled_date = any(excluded_dates))
      and old.scheduled_date >= least(scan_from, (now() at time zone (schedule->>'timezone'))::date);
  return old;
end $$;
create trigger remember_removed_occurrence after delete on sticky.tasks
for each row when (old.routine_id is not null and old.occurrence_status <> 'not_scheduled')
execute function sticky.remember_removed_occurrence();

-- Deleting a list ends the routines that lived there. Days that were recorded
-- while the routine was in another list stay in that list.
create function sticky.release_list_routines() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare routine uuid; other_list uuid;
begin
  if not exists (select 1 from sticky.users where id = old.user_id) then return old; end if;
  for routine in select id from sticky.routine_templates where list_id = old.id order by id loop
    select t.list_id into other_list from sticky.tasks t join sticky.lists l on l.id = t.list_id
      where t.routine_id = routine and t.list_id <> old.id order by t.scheduled_date desc limit 1;
    continue when other_list is null;
    update sticky.tasks set routine_id = null, scheduled_date = null, occurrence_status = null
      where routine_id = routine and list_id <> old.id and occurrence_status = 'pending'
        and scheduled_date >= (now() at time zone timezone)::date;
    update sticky.routine_templates set retired = true, list_id = other_list where id = routine;
    delete from sticky.task_recurrence_rules where id = routine;
  end loop;
  return old;
end $$;
create trigger release_list_routines before delete on sticky.lists
for each row execute function sticky.release_list_routines();

-- Record everything a delete is about to remove or unlink.
create function sticky.capture_deletion(p_undo_id uuid, p_user_id uuid, p_kind text, p_task_ids uuid[], p_routine_ids uuid[], p_list_id uuid default null)
returns void language sql security invoker set search_path = '' as $$
  insert into sticky.deleted_snapshots(id,user_id,kind,payload) values (p_undo_id,p_user_id,p_kind,jsonb_build_object(
    'lists', coalesce((select jsonb_agg(to_jsonb(x)) from sticky.lists x where x.id = p_list_id), '[]'),
    'list_links', coalesce((select jsonb_agg(to_jsonb(x)) from sticky.integration_list_links x where x.list_id = p_list_id), '[]'),
    'selected_list', (select x.selected_list_id from sticky.user_state x where x.user_id = p_user_id and x.selected_list_id = p_list_id),
    'templates', coalesce((select jsonb_agg(to_jsonb(x)) from sticky.routine_templates x where x.id = any(p_routine_ids)), '[]'),
    'versions', coalesce((select jsonb_agg(to_jsonb(x)) from sticky.routine_schedule_versions x where x.routine_id = any(p_routine_ids)), '[]'),
    'rules', coalesce((select jsonb_agg(to_jsonb(x)) from sticky.task_recurrence_rules x where x.id = any(p_routine_ids)), '[]'),
    -- Days in other lists that release_list_routines will unlink.
    'linked', coalesce((select jsonb_agg(jsonb_build_object('id',x.id,'routine_id',x.routine_id,'scheduled_date',x.scheduled_date,'occurrence_status',x.occurrence_status))
      from sticky.tasks x where p_list_id is not null and x.routine_id = any(p_routine_ids) and x.list_id <> p_list_id and x.occurrence_status = 'pending'), '[]'),
    'tasks', coalesce((select jsonb_agg(to_jsonb(x)) from sticky.tasks x where x.id = any(p_task_ids)), '[]'),
    'subtasks', coalesce((select jsonb_agg(to_jsonb(x)) from sticky.subtasks x where x.task_id = any(p_task_ids)), '[]'),
    'reminders', coalesce((select jsonb_agg(to_jsonb(x)) from sticky.task_reminders x where x.task_id = any(p_task_ids)), '[]'),
    'events', coalesce((select jsonb_agg(jsonb_build_object('id',x.id,'task_id',x.task_id)) from sticky.calendar_events x where x.task_id = any(p_task_ids)), '[]'),
    'activity', coalesce((select jsonb_agg(jsonb_build_object('id',x.id,'task_id',x.task_id,'list_id',x.list_id)) from sticky.task_activity x
      where x.task_id = any(p_task_ids) or x.list_id = p_list_id), '[]')
  ));
$$;

create function sticky.deletion_summary(p_undo_id uuid, p_user_id uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('undoId', s.id, 'kind', s.kind, 'restored', s.restored_at is not null,
    'taskIds', coalesce((select jsonb_agg(x->'id') from jsonb_array_elements(s.payload->'tasks') x), '[]'),
    'listIds', coalesce((select jsonb_agg(x->'id') from jsonb_array_elements(s.payload->'lists') x), '[]'))
  from sticky.deleted_snapshots s where s.id = p_undo_id and s.user_id = p_user_id;
$$;

-- p_scope: 'task' removes the row; 'occurrence' removes one day of a routine;
-- 'routine' stops the routine and keeps its recorded days. A repeated request
-- with the same undo id returns the first result.
create function sticky.delete_task_with_undo(p_undo_id uuid, p_task_id uuid, p_scope text default 'task', p_request_user_id uuid default null)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare uid uuid := sticky.resolve_command_user(p_request_user_id); t sticky.tasks; ids uuid[]; done jsonb;
begin
  if not sticky.is_active_user(uid) then raise exception 'Sticky account is not active.' using errcode = '42501'; end if;
  if p_undo_id is null or p_scope is null or p_scope not in ('task','occurrence','routine') then
    raise exception 'Choose what to delete: this task, one day, or the whole routine.' using errcode = '22023';
  end if;
  done := sticky.deletion_summary(p_undo_id, uid);
  if done is not null then return done; end if;
  select * into t from sticky.tasks where id = p_task_id and user_id = uid;
  if not found then raise exception 'That task no longer exists.' using errcode = 'P0002'; end if;
  -- Same lock order as reconciliation: routine first, then its days.
  if t.routine_id is not null then perform 1 from sticky.routine_templates where id = t.routine_id for update; end if;

  if p_scope = 'routine' and exists (select 1 from sticky.task_recurrence_rules where id = t.routine_id) then
    select coalesce(array_agg(id), '{}') into ids from sticky.tasks where routine_id = t.routine_id and not is_completed
      and occurrence_status in ('pending','not_scheduled') and scheduled_date >= (now() at time zone timezone)::date;
    perform sticky.capture_deletion(p_undo_id, uid, 'routine', ids, array[t.routine_id]);
    update sticky.routine_templates set retired = true where id = t.routine_id;
    delete from sticky.tasks where id = any(ids);
    delete from sticky.task_recurrence_rules where id = t.routine_id;
  else
    perform sticky.capture_deletion(p_undo_id, uid, case when t.routine_id is null then 'task' else 'occurrence' end, array[t.id], '{}');
    delete from sticky.tasks where id = t.id;
  end if;
  return sticky.deletion_summary(p_undo_id, uid);
end $$;

create function sticky.clear_completed_with_undo(p_undo_id uuid, p_list_id uuid, p_request_user_id uuid default null)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare uid uuid := sticky.resolve_command_user(p_request_user_id); ids uuid[]; done jsonb;
begin
  if not sticky.is_active_user(uid) then raise exception 'Sticky account is not active.' using errcode = '42501'; end if;
  if p_undo_id is null then raise exception 'An undo id is required.' using errcode = '22023'; end if;
  done := sticky.deletion_summary(p_undo_id, uid);
  if done is not null then return done; end if;
  if not exists (select 1 from sticky.lists where id = p_list_id and user_id = uid) then
    raise exception 'That list no longer exists.' using errcode = 'P0002';
  end if;
  select coalesce(array_agg(id), '{}') into ids from (
    select id from sticky.tasks where user_id = uid and list_id = p_list_id and is_completed for update) x;
  perform sticky.capture_deletion(p_undo_id, uid, 'completed', ids, '{}');
  delete from sticky.tasks where id = any(ids);
  return sticky.deletion_summary(p_undo_id, uid);
end $$;

create function sticky.delete_list_with_undo(p_undo_id uuid, p_list_id uuid, p_request_user_id uuid default null)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare uid uuid := sticky.resolve_command_user(p_request_user_id); ids uuid[]; routines uuid[]; done jsonb;
begin
  if not sticky.is_active_user(uid) then raise exception 'Sticky account is not active.' using errcode = '42501'; end if;
  if p_undo_id is null then raise exception 'An undo id is required.' using errcode = '22023'; end if;
  done := sticky.deletion_summary(p_undo_id, uid);
  if done is not null then return done; end if;
  perform 1 from sticky.lists where id = p_list_id and user_id = uid for update;
  if not found then raise exception 'That list no longer exists.' using errcode = 'P0002'; end if;
  select coalesce(array_agg(id), '{}') into routines from (
    select id from sticky.routine_templates where user_id = uid and list_id = p_list_id order by id for update) x;
  select coalesce(array_agg(id), '{}') into ids from sticky.tasks where user_id = uid and list_id = p_list_id;
  perform sticky.capture_deletion(p_undo_id, uid, 'list', ids, routines, p_list_id);
  delete from sticky.lists where id = p_list_id;
  return sticky.deletion_summary(p_undo_id, uid);
end $$;

create function sticky.restore_deleted(p_undo_id uuid, p_request_user_id uuid default null)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare uid uuid := sticky.resolve_command_user(p_request_user_id); snap sticky.deleted_snapshots; p jsonb;
begin
  if not sticky.is_active_user(uid) then raise exception 'Sticky account is not active.' using errcode = '42501'; end if;
  select * into snap from sticky.deleted_snapshots where id = p_undo_id and user_id = uid for update;
  if not found then raise exception 'This delete can no longer be undone.' using errcode = 'P0002'; end if;
  if snap.restored_at is not null then return sticky.deletion_summary(p_undo_id, uid); end if;
  p := snap.payload;

  insert into sticky.lists select * from jsonb_populate_recordset(null::sticky.lists, p->'lists') on conflict (id) do nothing;
  insert into sticky.integration_list_links select x.* from jsonb_populate_recordset(null::sticky.integration_list_links, p->'list_links') x
    where exists (select 1 from sticky.integration_accounts a where a.id = x.integration_account_id) on conflict do nothing;
  if exists (select 1 from jsonb_populate_recordset(null::sticky.tasks, p->'tasks') x
      where not exists (select 1 from sticky.lists l where l.id = x.list_id and l.user_id = uid)) then
    raise exception 'The list these tasks were in is gone. Restore the list first.' using errcode = '22023';
  end if;

  insert into sticky.routine_templates select * from jsonb_populate_recordset(null::sticky.routine_templates, p->'templates')
    on conflict (id) do update set list_id = excluded.list_id, template = excluded.template, schedule = excluded.schedule,
      tracking_since = excluded.tracking_since, scan_from = excluded.scan_from, generated_count = excluded.generated_count,
      retired = excluded.retired, excluded_dates = excluded.excluded_dates,
      detached_task_id = excluded.detached_task_id, detached_date = excluded.detached_date;
  insert into sticky.routine_schedule_versions select * from jsonb_populate_recordset(null::sticky.routine_schedule_versions, p->'versions')
    on conflict (id) do nothing;
  if exists (select 1 from jsonb_populate_recordset(null::sticky.tasks, p->'tasks') x
      where x.routine_id is not null and not exists (select 1 from sticky.routine_templates r where r.id = x.routine_id and r.user_id = uid)) then
    raise exception 'The routine these days belonged to is gone. Restore it first.' using errcode = '22023';
  end if;

  insert into sticky.tasks select * from jsonb_populate_recordset(null::sticky.tasks, p->'tasks') on conflict do nothing;
  update sticky.tasks t set routine_id = x.routine_id, scheduled_date = x.scheduled_date, occurrence_status = case when t.is_completed then 'completed' else x.occurrence_status end
    from jsonb_to_recordset(p->'linked') as x(id uuid, routine_id uuid, scheduled_date date, occurrence_status text)
    where t.id = x.id and t.user_id = uid and t.routine_id is null;
  -- The restored days are no longer removed days.
  update sticky.routine_templates r set excluded_dates = array(select d from unnest(r.excluded_dates) d
      where not exists (select 1 from sticky.tasks t where t.routine_id = r.id and t.scheduled_date = d))
    where r.user_id = uid and r.id in (select x.routine_id from jsonb_populate_recordset(null::sticky.tasks, p->'tasks') x);

  perform set_config('sticky.restoring', 'on', true);
  insert into sticky.task_recurrence_rules select * from jsonb_populate_recordset(null::sticky.task_recurrence_rules, p->'rules')
    on conflict (id) do nothing;
  perform set_config('sticky.restoring', '', true);

  insert into sticky.subtasks select * from jsonb_populate_recordset(null::sticky.subtasks, p->'subtasks') on conflict do nothing;
  insert into sticky.task_reminders select * from jsonb_populate_recordset(null::sticky.task_reminders, p->'reminders') on conflict do nothing;
  update sticky.calendar_events e set task_id = x.task_id from jsonb_to_recordset(p->'events') as x(id uuid, task_id uuid)
    where e.id = x.id and e.user_id = uid and e.task_id is null;
  update sticky.task_activity a set task_id = coalesce(a.task_id, t.id), list_id = coalesce(a.list_id, l.id)
    from jsonb_to_recordset(p->'activity') as x(id uuid, task_id uuid, list_id uuid)
      left join sticky.tasks t on t.id = x.task_id left join sticky.lists l on l.id = x.list_id
    where a.id = x.id and a.user_id = uid;
  update sticky.user_state set selected_list_id = (p->>'selected_list')::uuid
    where user_id = uid and p->>'selected_list' is not null;

  update sticky.deleted_snapshots set restored_at = now() where id = p_undo_id;
  return sticky.deletion_summary(p_undo_id, uid);
end $$;

-- Move a task and save the target list's order in one step. p_task_ids is the
-- target list's active order after the move, including the moved task.
create function sticky.move_task_to_position(p_task_id uuid, p_target_list_id uuid, p_task_ids uuid[], p_request_user_id uuid default null)
returns void language plpgsql security invoker set search_path = '' as $$
declare uid uuid := sticky.resolve_command_user(p_request_user_id); current_list uuid;
begin
  if not sticky.is_active_user(uid) then raise exception 'Sticky account is not active.' using errcode = '42501'; end if;
  if p_task_ids is null or not (p_task_id = any(p_task_ids)) then
    raise exception 'The new order must include the moved task.' using errcode = '22023';
  end if;
  select list_id into current_list from sticky.tasks where id = p_task_id and user_id = uid for update;
  if not found then raise exception 'That task no longer exists.' using errcode = 'P0002'; end if;
  if current_list <> p_target_list_id then perform sticky.move_task(p_task_id, p_target_list_id, uid); end if;
  perform sticky.reorder_tasks(p_target_list_id, p_task_ids, uid);
end $$;

revoke execute on function sticky.reconcile_routine_occurrences(uuid,timestamptz,uuid) from public,anon,authenticated;
revoke execute on function sticky.sync_occurrence_completion() from public,anon,authenticated;
revoke execute on function sticky.place_next_occurrence(uuid,date,uuid) from public,anon,authenticated;
revoke execute on function sticky.sync_routine_template() from public,anon,authenticated;
revoke execute on function sticky.remember_removed_occurrence() from public,anon,authenticated;
revoke execute on function sticky.release_list_routines() from public,anon,authenticated;
revoke execute on function sticky.capture_deletion(uuid,uuid,text,uuid[],uuid[],uuid) from public,anon,authenticated;
revoke execute on function sticky.deletion_summary(uuid,uuid) from public,anon,authenticated;
revoke execute on function sticky.delete_task_with_undo(uuid,uuid,text,uuid) from public,anon,authenticated;
revoke execute on function sticky.clear_completed_with_undo(uuid,uuid,uuid) from public,anon,authenticated;
revoke execute on function sticky.delete_list_with_undo(uuid,uuid,uuid) from public,anon,authenticated;
revoke execute on function sticky.restore_deleted(uuid,uuid) from public,anon,authenticated;
revoke execute on function sticky.move_task_to_position(uuid,uuid,uuid[],uuid) from public,anon,authenticated;
grant execute on function sticky.place_next_occurrence(uuid,date,uuid) to service_role;
grant execute on function sticky.capture_deletion(uuid,uuid,text,uuid[],uuid[],uuid) to service_role;
grant execute on function sticky.deletion_summary(uuid,uuid) to service_role;
grant execute on function sticky.delete_task_with_undo(uuid,uuid,text,uuid) to service_role;
grant execute on function sticky.clear_completed_with_undo(uuid,uuid,uuid) to service_role;
grant execute on function sticky.delete_list_with_undo(uuid,uuid,uuid) to service_role;
grant execute on function sticky.restore_deleted(uuid,uuid) to service_role;
grant execute on function sticky.move_task_to_position(uuid,uuid,uuid[],uuid) to service_role;
