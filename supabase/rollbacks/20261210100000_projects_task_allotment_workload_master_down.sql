-- Rollback for 20261210100000_projects_task_allotment_workload_master.sql
-- Removes only the Workload Master list. Tasks, assignees and history are untouched.
drop function if exists projects.task_allotment_remove_workload_member(text);
drop function if exists projects.task_allotment_add_workload_members(jsonb);
drop function if exists projects.task_allotment_search_employees(text, boolean);
drop function if exists projects.task_allotment_workload_list();
drop table if exists projects.task_allotment_workload_members;
notify pgrst, 'reload schema';
