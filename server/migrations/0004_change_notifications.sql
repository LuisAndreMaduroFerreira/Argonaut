-- Every change to what the app shows is announced on the channel argonaut_changes, with the
-- table's name as the message. The API listens and tells every open window, on this PC or
-- another, which reloads that part. Once per statement, not per row, and PostgreSQL sends a
-- message only when its transaction commits, folding repeats within it into one.
CREATE OR REPLACE FUNCTION argonaut_notify_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('argonaut_changes', TG_TABLE_NAME);
  RETURN NULL;
END
$$;

DO $$
DECLARE
  watched TEXT;
BEGIN
  FOREACH watched IN ARRAY ARRAY[
    'notes', 'note_groups', 'tasks', 'subtasks', 'task_completions', 'subtask_completions',
    'tests', 'test_folders', 'test_attempts', 'papers', 'paper_folders'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', watched || '_announce', watched);
    EXECUTE format(
      'CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON %I '
      'FOR EACH STATEMENT EXECUTE FUNCTION argonaut_notify_change()',
      watched || '_announce', watched);
  END LOOP;
END
$$;
