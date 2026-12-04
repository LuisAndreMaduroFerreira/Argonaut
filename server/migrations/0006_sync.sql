-- Decentralised sync, part 1: the event log (documentation/decentralised-sync-plan.md).
--
-- Every Argonaut is a peer; none is the master. Each change to what peers share (notes and work
-- pages, note groups, papers and their folders, kept spellings) is recorded here as an event,
-- by triggers, so every write path is covered, the cascades of a group delete included. Peers
-- exchange events; tests, tasks and the interface state are never shared, so they have no
-- events. Events that arrive from another peer are applied with argonaut.applying = 'on', which
-- keeps these triggers from recording them a second time as this peer's own.

-- This installation, and the peers it knows. A peer is never deleted, only forgotten, because
-- its events stay in the log.
CREATE TABLE peers (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  is_self boolean NOT NULL DEFAULT false,
  -- Where its sync port answers on the network ("192.168.1.20:8790"); null for this peer.
  address text,
  -- SHA-256 of its TLS certificate, pinned at pairing; null for this peer.
  cert_fingerprint text,
  forgotten_at timestamptz,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX peers_one_self ON peers (is_self) WHERE is_self;

-- This peer's counters: its own event numbers (seq) and its Lamport clock, one more than the
-- highest it has seen. Tie-breaks between peers use the Lamport clock, never wall time.
CREATE TABLE sync_clock (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  self_peer uuid NOT NULL REFERENCES peers (id),
  seq bigint NOT NULL DEFAULT 0,
  lamport bigint NOT NULL DEFAULT 0
);

CREATE TABLE events (
  id uuid PRIMARY KEY,
  peer uuid NOT NULL REFERENCES peers (id),
  seq bigint NOT NULL,
  lamport bigint NOT NULL,
  kind text NOT NULL,
  -- The note, group, paper or folder id, or "language:word" for a kept word.
  subject text NOT NULL,
  -- For notes: the events this one builds on (the note's heads when it was made).
  parents uuid[] NOT NULL DEFAULT '{}',
  body jsonb NOT NULL,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (peer, seq)
);
CREATE INDEX events_subject ON events (subject);
CREATE INDEX events_lamport ON events (lamport, peer);

-- Per note: its heads (the events nobody builds on yet; two or more means parallel edits that
-- need a review) and the review's state, filled in by later parts of the sync.
CREATE TABLE note_sync (
  note_id uuid PRIMARY KEY,
  heads uuid[] NOT NULL,
  proposal uuid,
  round integer NOT NULL DEFAULT 0,
  votes uuid[] NOT NULL DEFAULT '{}'
);

-- Last writer wins, for what is always accepted (folders, moves, papers): the newest event
-- applied to each key, by (lamport, peer). Keys: group:<id>, place:<note id>, paper:<id>,
-- paper_folder:<id>.
CREATE TABLE sync_lww (
  key text PRIMARY KEY,
  lamport bigint NOT NULL,
  peer uuid NOT NULL
);

-- This peer's TLS identity for the sync connector (server/src/certificate.ts), made on first use.
CREATE TABLE sync_identity (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  private_key text NOT NULL,
  certificate text NOT NULL,
  fingerprint text NOT NULL
);

INSERT INTO peers (id, name, is_self) VALUES (gen_random_uuid(), 'This PC', true);
INSERT INTO sync_clock (self_peer) SELECT id FROM peers WHERE is_self;

-- Records one event of this peer, and returns its id; null while events from another peer are
-- being applied.
CREATE FUNCTION argonaut_record(p_kind text, p_subject text, p_body jsonb, p_parents uuid[], p_lww_key text)
RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  clock sync_clock%ROWTYPE;
  event_id uuid := gen_random_uuid();
BEGIN
  IF current_setting('argonaut.applying', true) = 'on' THEN
    RETURN NULL;
  END IF;
  UPDATE sync_clock SET seq = seq + 1, lamport = lamport + 1 RETURNING * INTO clock;
  IF NOT FOUND THEN
    -- A database made from database/schema.sql (schema only, no rows): this installation
    -- becomes a peer on its first change.
    INSERT INTO peers (id, name, is_self) VALUES (gen_random_uuid(), 'This PC', true);
    INSERT INTO sync_clock (self_peer, seq, lamport) SELECT id, 1, 1 FROM peers WHERE is_self RETURNING * INTO clock;
  END IF;
  INSERT INTO events (id, peer, seq, lamport, kind, subject, parents, body)
  VALUES (event_id, clock.self_peer, clock.seq, clock.lamport, p_kind, p_subject, COALESCE(p_parents, '{}'), p_body);
  IF p_lww_key IS NOT NULL THEN
    INSERT INTO sync_lww (key, lamport, peer) VALUES (p_lww_key, clock.lamport, clock.self_peer)
    ON CONFLICT (key) DO UPDATE SET lamport = EXCLUDED.lamport, peer = EXCLUDED.peer;
  END IF;
  RETURN event_id;
END
$$;

-- Notes: what is written (title, text, tags, language) is a note.created / note.edited event
-- that builds on the note's heads; where it is filed (group, position) is a note.filed event,
-- last writer wins. A save that changes only the edited time is still a save, so the log alone
-- rebuilds every field.
CREATE FUNCTION argonaut_record_note() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  current_heads uuid[];
  event_id uuid;
BEGIN
  IF current_setting('argonaut.applying', true) = 'on' THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' THEN
    SELECT heads INTO current_heads FROM note_sync WHERE note_id = OLD.id;
    event_id := argonaut_record('note.deleted', OLD.id::text, '{}'::jsonb, current_heads, NULL);
    UPDATE note_sync SET heads = ARRAY[event_id] WHERE note_id = OLD.id;
    RETURN NULL;
  END IF;
  SELECT heads INTO current_heads FROM note_sync WHERE note_id = NEW.id;
  IF TG_OP = 'INSERT'
     OR NEW.title IS DISTINCT FROM OLD.title OR NEW.content IS DISTINCT FROM OLD.content
     OR NEW.tags IS DISTINCT FROM OLD.tags OR NEW.language IS DISTINCT FROM OLD.language
     OR NEW.updated_at IS DISTINCT FROM OLD.updated_at THEN
    event_id := argonaut_record(
      CASE WHEN TG_OP = 'INSERT' THEN 'note.created' ELSE 'note.edited' END,
      NEW.id::text,
      jsonb_build_object('title', NEW.title, 'content', NEW.content, 'tags', to_jsonb(NEW.tags),
                         'language', NEW.language, 'createdAt', NEW.created_at, 'updatedAt', NEW.updated_at),
      current_heads,
      NULL);
    INSERT INTO note_sync (note_id, heads) VALUES (NEW.id, ARRAY[event_id])
    ON CONFLICT (note_id) DO UPDATE SET heads = EXCLUDED.heads;
  END IF;
  IF TG_OP = 'INSERT' OR NEW.group_id IS DISTINCT FROM OLD.group_id OR NEW.position IS DISTINCT FROM OLD.position THEN
    PERFORM argonaut_record('note.filed', NEW.id::text,
      jsonb_build_object('groupId', NEW.group_id, 'position', NEW.position), NULL, 'place:' || NEW.id);
  END IF;
  RETURN NULL;
END
$$;

CREATE FUNCTION argonaut_record_group() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM argonaut_record('group.deleted', OLD.id::text, '{}'::jsonb, NULL, 'group:' || OLD.id);
  ELSE
    PERFORM argonaut_record('group.set', NEW.id::text,
      jsonb_build_object('parentId', NEW.parent_id, 'section', NEW.section, 'name', NEW.name, 'createdAt', NEW.created_at),
      NULL, 'group:' || NEW.id);
  END IF;
  RETURN NULL;
END
$$;

CREATE FUNCTION argonaut_record_paper() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM argonaut_record('paper.deleted', OLD.id::text, '{}'::jsonb, NULL, 'paper:' || OLD.id);
  ELSE
    PERFORM argonaut_record('paper.set', NEW.id::text,
      jsonb_build_object('title', NEW.title, 'authors', NEW.authors, 'year', NEW.year, 'doi', NEW.doi,
                         'fileName', NEW.file_name, 'byteSize', NEW.byte_size, 'pages', NEW.pages,
                         'sha256', NEW.sha256, 'folderId', NEW.folder_id, 'createdAt', NEW.created_at),
      NULL, 'paper:' || NEW.id);
  END IF;
  RETURN NULL;
END
$$;

CREATE FUNCTION argonaut_record_paper_folder() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM argonaut_record('paper_folder.deleted', OLD.id::text, '{}'::jsonb, NULL, 'paper_folder:' || OLD.id);
  ELSE
    PERFORM argonaut_record('paper_folder.set', NEW.id::text,
      jsonb_build_object('name', NEW.name, 'createdAt', NEW.created_at), NULL, 'paper_folder:' || NEW.id);
  END IF;
  RETURN NULL;
END
$$;

-- Kept spellings are only ever added, by every peer: a union, never a conflict.
CREATE FUNCTION argonaut_record_word() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM argonaut_record('word.kept', NEW.language || ':' || NEW.word,
    jsonb_build_object('language', NEW.language, 'word', NEW.word), NULL, NULL);
  RETURN NULL;
END
$$;

-- The starting events: today's data, as if each item had just been made on this peer. Groups
-- go parents first, so a peer replaying the log never meets a child before its parent.
DO $$
DECLARE
  row record;
  event_id uuid;
BEGIN
  FOR row IN
    WITH RECURSIVE tree AS (
      SELECT g.*, 0 AS depth FROM note_groups g WHERE parent_id IS NULL
      UNION ALL
      SELECT g.*, t.depth + 1 FROM note_groups g JOIN tree t ON g.parent_id = t.id
    )
    SELECT * FROM tree ORDER BY depth, created_at
  LOOP
    PERFORM argonaut_record('group.set', row.id::text,
      jsonb_build_object('parentId', row.parent_id, 'section', row.section, 'name', row.name, 'createdAt', row.created_at),
      NULL, 'group:' || row.id);
  END LOOP;

  FOR row IN SELECT * FROM paper_folders ORDER BY created_at LOOP
    PERFORM argonaut_record('paper_folder.set', row.id::text,
      jsonb_build_object('name', row.name, 'createdAt', row.created_at), NULL, 'paper_folder:' || row.id);
  END LOOP;

  FOR row IN SELECT * FROM papers ORDER BY created_at LOOP
    PERFORM argonaut_record('paper.set', row.id::text,
      jsonb_build_object('title', row.title, 'authors', row.authors, 'year', row.year, 'doi', row.doi,
                         'fileName', row.file_name, 'byteSize', row.byte_size, 'pages', row.pages,
                         'sha256', row.sha256, 'folderId', row.folder_id, 'createdAt', row.created_at),
      NULL, 'paper:' || row.id);
  END LOOP;

  FOR row IN SELECT * FROM notes ORDER BY created_at, id LOOP
    event_id := argonaut_record('note.created', row.id::text,
      jsonb_build_object('title', row.title, 'content', row.content, 'tags', to_jsonb(row.tags),
                         'language', row.language, 'createdAt', row.created_at, 'updatedAt', row.updated_at),
      '{}', NULL);
    INSERT INTO note_sync (note_id, heads) VALUES (row.id, ARRAY[event_id]);
    PERFORM argonaut_record('note.filed', row.id::text,
      jsonb_build_object('groupId', row.group_id, 'position', row.position), NULL, 'place:' || row.id);
  END LOOP;

  FOR row IN SELECT * FROM kept_words ORDER BY created_at LOOP
    PERFORM argonaut_record('word.kept', row.language || ':' || row.word,
      jsonb_build_object('language', row.language, 'word', row.word), NULL, NULL);
  END LOOP;
END
$$;

-- Windows reload their review list when events arrive (the live updates of migration 0004).
CREATE TRIGGER events_announce AFTER INSERT ON events
  FOR EACH STATEMENT EXECUTE FUNCTION argonaut_notify_change();

CREATE TRIGGER notes_record AFTER INSERT OR UPDATE OR DELETE ON notes
  FOR EACH ROW EXECUTE FUNCTION argonaut_record_note();
CREATE TRIGGER note_groups_record AFTER INSERT OR UPDATE OR DELETE ON note_groups
  FOR EACH ROW EXECUTE FUNCTION argonaut_record_group();
CREATE TRIGGER papers_record AFTER INSERT OR UPDATE OR DELETE ON papers
  FOR EACH ROW EXECUTE FUNCTION argonaut_record_paper();
CREATE TRIGGER paper_folders_record AFTER INSERT OR UPDATE OR DELETE ON paper_folders
  FOR EACH ROW EXECUTE FUNCTION argonaut_record_paper_folder();
CREATE TRIGGER kept_words_record AFTER INSERT ON kept_words
  FOR EACH ROW EXECUTE FUNCTION argonaut_record_word();
