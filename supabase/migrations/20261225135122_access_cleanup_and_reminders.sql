-- Access removal, account deletion, retention, and safe reminder replacement.

-- Deleting an account cascades through its tasks, lists and events. The owner
-- row is already gone by then, so there is nobody to queue provider work for.
create or replace function sticky.enqueue_connected_outbox() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_owner_id uuid;
  v_aggregate_id uuid;
  v_aggregate_type text;
  v_event_type text;
  v_event_payload jsonb;
  v_external_links jsonb := '[]'::jsonb;
begin
  v_owner_id := coalesce(new.user_id, old.user_id);
  if not exists (select 1 from sticky.users where id = v_owner_id) then return coalesce(new, old); end if;
  v_aggregate_id := coalesce(new.id, old.id);
  v_aggregate_type := case when tg_table_name = 'tasks' then 'task' else 'list' end;
  v_event_type := v_aggregate_type || case when tg_op = 'DELETE' then '.deleted' else '.upserted' end;
  v_event_payload := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;

  if tg_op = 'DELETE' and tg_table_name = 'tasks' then
    select coalesce(
      jsonb_agg(jsonb_build_object(
        'integrationAccountId', link.integration_account_id,
        'externalListId', link.external_list_id,
        'externalTaskId', link.external_task_id
      )),
      '[]'::jsonb
    )
    into v_external_links
    from sticky.integration_task_links as link
    where link.task_id = old.id;

    v_event_payload := v_event_payload || jsonb_build_object('externalLinks', v_external_links);
  end if;

  insert into sticky.outbox_events (user_id, aggregate_type, aggregate_id, event_type, payload, idempotency_key)
  values (
    v_owner_id, v_aggregate_type, v_aggregate_id, v_event_type, v_event_payload,
    'db:' || tg_table_name || ':' || v_aggregate_id::text || ':' || txid_current()::text || ':' || lower(tg_op)
  )
  on conflict on constraint outbox_events_user_id_idempotency_key_event_type_key do nothing;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create or replace function sticky.enqueue_calendar_outbox() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := coalesce(new.user_id, old.user_id);
  aggregate_id uuid := coalesce(new.id, old.id);
  event_payload jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  external_links jsonb := '[]'::jsonb;
begin
  if not exists (select 1 from sticky.users where id = owner_id) then return coalesce(new, old); end if;
  if tg_op = 'DELETE' then
    select coalesce(
      jsonb_agg(jsonb_build_object(
        'integrationAccountId', link.integration_account_id,
        'externalCalendarId', link.external_calendar_id,
        'externalEventId', link.external_event_id
      )),
      '[]'::jsonb
    )
    into external_links
    from sticky.integration_event_links link
    where link.event_id = old.id;

    event_payload := event_payload || jsonb_build_object('externalLinks', external_links);
  end if;

  insert into sticky.outbox_events (user_id, aggregate_type, aggregate_id, event_type, payload, idempotency_key)
  values (
    owner_id, 'calendar_event', aggregate_id,
    case when tg_op = 'DELETE' then 'calendar_event.deleted' else 'calendar_event.upserted' end,
    event_payload,
    'db:calendar_events:' || aggregate_id::text || ':' || txid_current()::text || ':' || lower(tg_op)
  )
  on conflict on constraint outbox_events_user_id_idempotency_key_event_type_key do nothing;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

-- Account deletion runs this trigger as Supabase's Auth role, which cannot read
-- this schema. A trigger function cannot be called directly.
alter function sticky.reconcile_parent_due_for_subtask_change() security definer;
revoke execute on function sticky.reconcile_parent_due_for_subtask_change() from public,anon,authenticated;

-- Turning an account off also ends everything that acts on its behalf. Nothing
-- is deleted except unused sign-in codes; the owner's tasks stay.
create function sticky.deactivate_unlisted_users(p_email text default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare ids uuid[];
begin
  select coalesce(array_agg(u.id), '{}') into ids from sticky.users u
    where (p_email is null or lower(u.email) = lower(p_email))
      and not exists (select 1 from sticky.allowed_emails a where lower(a.email) = lower(u.email) and a.is_active);
  update sticky.users set is_active = false where id = any(ids) and is_active;
  update sticky.api_credentials set revoked_at = now() where user_id = any(ids) and revoked_at is null;
  delete from sticky.oauth_codes where user_id = any(ids);
  update sticky.integration_accounts set status = 'revoked', encrypted_credentials = null
    where user_id = any(ids) and (status <> 'revoked' or encrypted_credentials is not null);
  return cardinality(ids);
end $$;

create function sticky.enforce_allowed_email() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform sticky.deactivate_unlisted_users(old.email);
  return null;
end $$;
create trigger enforce_allowed_email_change after update of email, is_active on sticky.allowed_emails
for each row execute function sticky.enforce_allowed_email();
create trigger enforce_allowed_email_removal after delete on sticky.allowed_emails
for each row execute function sticky.enforce_allowed_email();

-- Accounts whose email was removed before this rule existed.
select sticky.deactivate_unlisted_users();

-- The owner role now decides who may send through the shared Poke key, so an
-- email added without a role must not receive it. Existing rows are unchanged.
alter table sticky.allowed_emails alter column role set default 'member';

-- New API tokens were kept in plain text in the retry record.
update sticky.idempotency_records set response_body = response_body - 'token' where response_body ? 'token';

-- An unknown timezone makes every later reconciliation for that owner fail.
do $$
declare names text[] := array(select lower(name) from pg_catalog.pg_timezone_names);
begin
  alter table sticky.tasks disable trigger user;
  alter table sticky.task_recurrence_rules disable trigger user;
  update sticky.tasks set timezone = 'America/Chicago' where not (lower(timezone) = any(names));
  update sticky.task_recurrence_rules set timezone = 'America/Chicago' where not (lower(timezone) = any(names));
  update sticky.routine_templates set schedule = jsonb_set(schedule, '{timezone}', '"America/Chicago"')
    where not (lower(schedule->>'timezone') = any(names));
  update sticky.user_preferences set daily_agenda_timezone = 'America/Chicago' where not (lower(daily_agenda_timezone) = any(names));
  alter table sticky.tasks enable trigger user;
  alter table sticky.task_recurrence_rules enable trigger user;
end $$;

-- Bookkeeping only. Tasks, completed tasks and routine history never expire.
create function sticky.cleanup_expired_records(p_retention interval default interval '60 days', p_limit integer default 5000)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare cutoff timestamptz := now() - p_retention; events integer; retries integer; codes integer; tokens integer; snapshots integer;
begin
  if p_retention is null or p_retention < interval '30 days' then
    raise exception 'Retention cannot be shorter than 30 days.' using errcode = '22023';
  end if;
  delete from sticky.outbox_events where id in (select id from sticky.outbox_events where created_at < cutoff limit p_limit);
  get diagnostics events = row_count;
  delete from sticky.idempotency_records where id in (select id from sticky.idempotency_records where created_at < cutoff and expires_at < now() limit p_limit);
  get diagnostics retries = row_count;
  delete from sticky.oauth_codes where code_hash in (select code_hash from sticky.oauth_codes where expires_at < cutoff limit p_limit);
  get diagnostics codes = row_count;
  delete from sticky.oauth_refresh_tokens where token_hash in (select token_hash from sticky.oauth_refresh_tokens where expires_at < cutoff limit p_limit);
  get diagnostics tokens = row_count;
  delete from sticky.deleted_snapshots where id in (select id from sticky.deleted_snapshots where created_at < cutoff limit p_limit);
  get diagnostics snapshots = row_count;
  return jsonb_build_object('outboxEvents', events, 'idempotencyRecords', retries, 'oauthCodes', codes,
    'refreshTokens', tokens, 'deletedSnapshots', snapshots);
end $$;
create index outbox_events_created_idx on sticky.outbox_events(created_at);
create index idempotency_records_created_idx on sticky.idempotency_records(created_at);

-- Cancel the old reminder and save the new one together, so a failure can
-- never leave the task without the reminder it already had.
create function sticky.replace_task_reminder(p_task_id uuid, p_kind text, p_remind_at timestamptz, p_relative_minutes integer, p_channels text[], p_request_user_id uuid default null)
returns sticky.task_reminders language plpgsql security invoker set search_path = '' as $$
declare uid uuid := sticky.resolve_command_user(p_request_user_id); saved sticky.task_reminders;
begin
  if not sticky.is_active_user(uid) then raise exception 'Sticky account is not active.' using errcode = '42501'; end if;
  perform 1 from sticky.tasks where id = p_task_id and user_id = uid for update;
  if not found then raise exception 'That task no longer exists.' using errcode = 'P0002'; end if;
  update sticky.task_reminders set status = 'cancelled' where user_id = uid and task_id = p_task_id and status = 'scheduled';
  insert into sticky.task_reminders(user_id,task_id,kind,remind_at,relative_minutes,channels)
    values (uid,p_task_id,p_kind,p_remind_at,p_relative_minutes,p_channels) returning * into saved;
  return saved;
end $$;

revoke execute on function sticky.enqueue_connected_outbox() from public,anon,authenticated;
revoke execute on function sticky.enqueue_calendar_outbox() from public,anon,authenticated;
revoke execute on function sticky.deactivate_unlisted_users(text) from public,anon,authenticated;
revoke execute on function sticky.enforce_allowed_email() from public,anon,authenticated;
revoke execute on function sticky.cleanup_expired_records(interval,integer) from public,anon,authenticated;
revoke execute on function sticky.replace_task_reminder(uuid,text,timestamptz,integer,text[],uuid) from public,anon,authenticated;
grant execute on function sticky.cleanup_expired_records(interval,integer) to service_role;
grant execute on function sticky.replace_task_reminder(uuid,text,timestamptz,integer,text[],uuid) to service_role;
