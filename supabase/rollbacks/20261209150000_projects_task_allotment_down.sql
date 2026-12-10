-- Rollback for 20261209150000_projects_task_allotment.sql
-- Removes only the Task Allotment objects. WARNING: deletes all Task Allotment data
-- (tasks, assignees, history). Take a backup first if the module was used:
--   create table public.task_allotments_backup as table projects.task_allotments; (etc.)

-- Workload Master (20261210100000) depends on these helpers; remove it first if present.
drop function if exists projects.task_allotment_remove_workload_member(text);
drop function if exists projects.task_allotment_add_workload_members(jsonb);
drop function if exists projects.task_allotment_search_employees(text, boolean);
drop function if exists projects.task_allotment_workload_list();
drop table if exists projects.task_allotment_workload_members;

drop function if exists projects.delete_task_allotment(uuid, text);
drop function if exists projects.decide_task_allotment_completion(uuid, boolean, text);
drop function if exists projects.acknowledge_task_allotment(uuid, text);
drop function if exists projects.comment_task_allotment(uuid, text);
drop function if exists projects.set_task_allotment_status(uuid, text, text);
drop function if exists projects.update_task_allotment(uuid, jsonb, timestamptz);
drop function if exists projects.create_task_allotment(jsonb);
drop function if exists projects.task_allotment_resolve_assignees(jsonb);
drop function if exists projects.task_allotment_clean(jsonb);
drop function if exists projects.task_allotment_lookups();
drop function if exists projects.task_allotment_employees();
drop function if exists projects.task_allotment_context();
drop function if exists projects.task_allotment_log(uuid, text, text, text);

drop table if exists projects.task_allotment_events;
drop table if exists projects.task_allotment_assignees;
drop table if exists projects.task_allotments;
drop sequence if exists projects.task_allotment_letter_seq;

drop function if exists projects.task_allotment_events_immutable();
drop function if exists projects.task_allotment_can_work(uuid);
drop function if exists projects.task_allotment_can_edit(uuid);
drop function if exists projects.task_allotment_can_decide(uuid);
drop function if exists projects.task_allotment_is_assignee(uuid);
drop function if exists projects.task_allotment_is_manager();
drop function if exists projects.task_allotment_actor_name();
drop function if exists projects.task_allotment_my_code();
drop function if exists projects.task_allotment_is_admin();
drop function if exists projects.task_allotment_can_access();
drop function if exists projects.task_allotment_norm(text);

notify pgrst, 'reload schema';
