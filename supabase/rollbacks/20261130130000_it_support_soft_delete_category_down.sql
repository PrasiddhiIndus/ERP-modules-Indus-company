-- Rollback: 20261130130000_it_support_soft_delete_category.sql

DROP FUNCTION IF EXISTS public.it_soft_delete_category(uuid, text);
