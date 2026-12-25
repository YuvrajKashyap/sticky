import { z } from "zod";
import { idSchema, versionSchema } from "./api";
import { stickyColorSchema } from "./lists";
import { timeZoneSchema } from "./timezone";

export const taskDtoSchema = z.object({
  id: idSchema,
  userId: idSchema,
  listId: idSchema,
  title: z.string(),
  details: z.string(),
  color: stickyColorSchema,
  dueDate: z.iso.date().nullable(),
  dueTime: z.string().nullable(),
  timezone: z.string(),
  isCompleted: z.boolean(),
  completedAt: z.iso.datetime().nullable(),
  routineId: idSchema.nullable().optional(),
  scheduledDate: z.iso.date().nullable().optional(),
  occurrenceStatus: z.enum(["pending", "completed", "not_completed", "skipped", "unknown", "not_scheduled"]).nullable().optional(),
  sortOrder: z.number().int(),
  completedSortOrder: z.number().int().nullable(),
  version: versionSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const subtaskDtoSchema = z.object({
  id: idSchema,
  userId: idSchema,
  taskId: idSchema,
  title: z.string(),
  dueDate: z.iso.date().nullable(),
  isCompleted: z.boolean(),
  completedAt: z.iso.datetime().nullable(),
  sortOrder: z.number().int(),
  version: versionSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const createTaskSchema = z.object({
  id: idSchema.optional(),
  listId: idSchema,
  title: z.string().trim().min(1).max(180),
  details: z.string().max(20_000).default(""),
  color: stickyColorSchema.default("sun"),
  dueDate: z.iso.date().nullable().default(null),
  dueTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/).nullable().default(null),
  timezone: timeZoneSchema.default("America/Chicago"),
  sortOrder: z.number().int().min(0).optional(),
});

export const updateTaskSchema = z.object({
  version: versionSchema,
  title: z.string().trim().min(1).max(180).optional(),
  details: z.string().max(20_000).optional(),
  color: stickyColorSchema.optional(),
  dueDate: z.iso.date().nullable().optional(),
  dueTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/).nullable().optional(),
  timezone: timeZoneSchema.optional(),
});

export const moveTaskSchema = z.object({
  targetListId: idSchema,
  version: versionSchema,
});

/** For a repeating task: one day only, or stop the routine and keep its past days. */
export const deleteTaskScopeSchema = z.enum(["occurrence", "routine"]);

export const completeTaskSchema = z.object({ version: versionSchema });
export const reorderTasksSchema = z.object({
  taskIds: z.array(idSchema).min(1),
  listId: idSchema,
});

export const createSubtaskSchema = z.object({
  id: idSchema.optional(),
  title: z.string().trim().min(1).max(160),
  dueDate: z.iso.date().nullable().default(null),
  sortOrder: z.number().int().min(0).optional(),
});

export const updateSubtaskSchema = z.object({
  version: versionSchema,
  title: z.string().trim().min(1).max(160).optional(),
  dueDate: z.iso.date().nullable().optional(),
});

export const reorderSubtasksSchema = z.object({
  taskId: idSchema,
  subtaskIds: z.array(idSchema).min(1),
});

export type DeleteTaskScope = z.infer<typeof deleteTaskScopeSchema>;
export type TaskDto = z.infer<typeof taskDtoSchema>;
export type SubtaskDto = z.infer<typeof subtaskDtoSchema>;
export type CreateTaskInput = z.infer<typeof createTaskSchema>;
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;
export type CreateSubtaskInput = z.infer<typeof createSubtaskSchema>;
export type UpdateSubtaskInput = z.infer<typeof updateSubtaskSchema>;
