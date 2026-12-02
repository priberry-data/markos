-- Slice 6a-3 (D61–D68): Add a role. A hired seat joins only through markos_hire_seat, from a
-- `hire` decision the founder approved; a trial of 14 full nights (with the seat on); and the
-- day-14 card (`trial`). Restore rules 22 and 26 (SLICE6-PLAN): only decisions.kind widens, and
-- every new column is nullable or has a default.

-- 1. Decision kinds: the 4b pattern.
alter table decisions drop constraint if exists decisions_kind_check;
alter table decisions add constraint decisions_kind_check
  check (kind in ('brief', 'clarify', 'question', 'gap', 'health', 'hire', 'trial'));
-- A hire decision hires once: set inside markos_hire_seat, in the same transaction.
alter table decisions add column if not exists used_at timestamptz;

-- 2. The seats' trial columns.
alter table seats add column if not exists trial_started_at timestamptz;
-- The full nights counted toward the trial, by night id: a resumed night or a second run of the
-- count never counts one twice. Its length is the trial's night count.
alter table seats add column if not exists trial_nights text[] not null default '{}';
alter table seats add column if not exists trial_extended boolean not null default false;
alter table seats add column if not exists trial_kept_at timestamptz;
-- Each moved word and the seat it came from ({"brand": "cmo"}): Retire gives them back.
alter table seats add column if not exists words_from jsonb;
-- Why a seat waits (6b: 'connection'). Null: it doesn't.
alter table seats add column if not exists waiting_for text;

-- 3. The templates, as SQL: the allowlist. lib/company/templates.ts holds the same five, and
-- tests/company/hire-sql.test.ts checks the two agree. Nothing else can name a template.
create or replace function markos_hire_template(p_key text)
returns table (name text, title text, runs_as text, capabilities text[], words text[])
language sql immutable set search_path = public as $$
  select t.name, t.title, t.runs_as, t.capabilities, t.words from (values
    ('designer', 'Designer', 'keeps the look of your posts and pages consistent', 'creative', array['files'], array['brand', 'visual design']),
    ('community', 'Community Manager', 'finds where your users talk and drafts replies', 'distribution', array['web'], array['communities', 'influencers', 'forums and groups']),
    ('recruiter', 'Recruiter', 'drafts job posts and keeps a list of candidates you name', 'ea', array[]::text[], array['recruiting fellows or candidates', 'job posts', 'hiring plans']),
    ('legal', 'Legal & Compliance', 'drafts terms, privacy pages and checklists for a lawyer to read', 'review', array[]::text[], array['legal papers', 'contracts', 'terms and privacy pages', 'compliance']),
    ('security', 'Security', 'reads your code for risky patterns and writes fixes for you to apply', 'platform', array['files'], array['security', 'secrets in code', 'dependency risks'])
  ) t(key, name, title, runs_as, capabilities, words)
  where t.key = p_key
$$;
revoke execute on function markos_hire_template(text) from public;
grant execute on function markos_hire_template(text) to service_role;

-- 4. A retired (or retiring) hired seat's words go back to the seats they came from, when that
-- seat is still on the team and nobody else owns the word now; otherwise the word is left with
-- nobody (the gap ledger picks it up when an ask needs it). Used by Retire and by a restore.
create or replace function markos_return_seat_words(p_key text) returns int
language plpgsql set search_path = public as $$
declare
  s seats%rowtype;
  w text;
  owner text;
  n int := 0;
begin
  select * into s from seats where key = p_key for update;
  if not found then return 0; end if;
  for w, owner in select e.key, e.value from jsonb_each_text(coalesce(s.words_from, '{}'::jsonb)) e loop
    if exists (select 1 from seats o where o.key = owner and o.status <> 'retired')
       and not exists (select 1 from seats o where o.key <> p_key and o.status <> 'retired'
                         and lower(btrim(w)) = any (array(select lower(btrim(x)) from unnest(o.owns) x))) then
      update seats set owns = owns || array[w] where key = owner;
      n := n + 1;
    end if;
  end loop;
  update seats set owns = '{}', words_from = null where key = p_key;
  return n;
end $$;
revoke execute on function markos_return_seat_words(text) from public;
grant execute on function markos_return_seat_words(text) to service_role;

-- 5. The one seat insert (D64). In one transaction: one hire at a time (an advisory lock, so two
-- different approved hires can't both see the last trial place); the decision locked and checked
-- (a `hire`, approved by the founder, never used); its template key, written by code into the
-- decision's key ('hire:<template>:…'), checked against the allowlist; at most 2 on trial and 20
-- on the team; the seat inserted with origin 'founder' (or a retired founder seat of that key
-- reactivated, its history kept); the template's words moved from their owners (recorded in
-- words_from); the overlap check. Any refusal raises, and nothing changes.
create or replace function markos_hire_seat(p_decision uuid, p_now timestamptz) returns text
language plpgsql set search_path = public as $$
declare
  d decisions%rowtype;
  t record;
  k text;
  old seats%rowtype;
  w text;
  owner text;
  moved jsonb := '{}'::jsonb;
  clash text;
  had boolean := false;
begin
  perform pg_advisory_xact_lock(hashtext('markos_hire_seat'));
  select * into d from decisions where id = p_decision for update;
  if not found or d.kind <> 'hire' or d.state <> 'approved' or d.answered_by is distinct from 'founder' then
    raise exception 'HIRE_REFUSED: not a hire you approved';
  end if;
  if d.used_at is not null then raise exception 'HIRE_USED: this hire was already made'; end if;
  k := split_part(d.key, ':', 2);
  select * into t from markos_hire_template(k);
  if not found then raise exception 'HIRE_REFUSED: % is not a role you can add', k; end if;
  select * into old from seats where key = k for update;
  had := found;
  if had and old.status <> 'retired' then raise exception 'HIRE_ON_TEAM: % is already on the team', t.name; end if;
  if had and old.origin <> 'founder' then raise exception 'HIRE_REFUSED: % is not a hired seat', k; end if;
  if (select count(*) from seats where origin = 'founder' and status <> 'retired'
        and trial_started_at is not null and trial_kept_at is null) >= 2 then
    raise exception 'TRIAL_FULL: two roles are already on trial';
  end if;
  if (select count(*) from seats where status <> 'retired') >= 20 then
    raise exception 'TEAM_FULL: the team has 20 seats';
  end if;
  -- The words: each moves from the seat that owns it now, or is new.
  foreach w in array t.words loop
    select o.key into owner from seats o
     where o.status <> 'retired' and o.key <> k
       and lower(btrim(w)) = any (array(select lower(btrim(x)) from unnest(o.owns) x))
     limit 1;
    if owner is not null then
      update seats set owns = array(select x from unnest(owns) with ordinality u(x, i) where lower(btrim(x)) <> lower(btrim(w)) order by i)
       where key = owner;
      moved := moved || jsonb_build_object(w, owner);
    end if;
    owner := null;
  end loop;
  if had then
    update seats set name = t.name, title = t.title, runs_as = t.runs_as, reports_to = 'founder', owns = t.words,
      capabilities = t.capabilities, status = 'active', tripped_at = null, tripped_reason = null, trip_cleared_at = null,
      night_calls = 6, trial_started_at = p_now, trial_nights = '{}', trial_extended = false, trial_kept_at = null,
      words_from = moved, waiting_for = null
     where key = k;
  else
    insert into seats (key, name, title, runs_as, model, reports_to, owns, capabilities, level, status, origin, created_at,
                       night_calls, trial_started_at, trial_nights, trial_extended, words_from)
    values (k, t.name, t.title, t.runs_as, null, 'founder', t.words, t.capabilities, 'L2', 'active', 'founder', p_now,
            6, p_now, '{}', false, moved);
  end if;
  -- Two seats never own one phrase (lib/company/registry.ts overlaps, the whole-phrase rule).
  select p into clash from (
    select lower(btrim(x)) p from seats s, unnest(s.owns) x where s.status <> 'retired' and btrim(x) <> ''
  ) q group by p having count(*) > 1 limit 1;
  if clash is not null then raise exception 'HIRE_CLASH: another seat already owns %', clash; end if;
  update decisions set used_at = p_now where id = p_decision;
  return k;
end $$;
revoke execute on function markos_hire_seat(uuid, timestamptz) from public;
grant execute on function markos_hire_seat(uuid, timestamptz) to service_role;

-- 6. Retire a hired seat (D66): retired, its words given back. Its open work is cancelled by the
-- app (lib/company/seats.ts retireSeat), which also stops what it is doing now.
create or replace function markos_retire_hired_seat(p_key text, p_now timestamptz) returns boolean
language plpgsql set search_path = public as $$
declare
  s seats%rowtype;
begin
  select * into s from seats where key = p_key for update;
  if not found or s.origin <> 'founder' then raise exception 'RETIRE_REFUSED: % is not a hired seat', p_key; end if;
  if s.status = 'retired' then return false; end if;
  update seats set status = 'retired' where key = p_key;
  perform markos_return_seat_words(p_key);
  return true;
end $$;
revoke execute on function markos_retire_hired_seat(text, timestamptz) from public;
grant execute on function markos_retire_hired_seat(text, timestamptz) to service_role;

-- 7. Restore rule 22: what the live install had is never loosened by a backup. Off stays off,
-- the earlier trip and the lower limit are kept (5a-5, 5b-4), and a hired seat retired on the
-- live side stays retired, with its words given back. A founder seat the backup lacks is never
-- inserted (the backup's rows are the table).
create or replace function markos_keep_seat_controls(p jsonb) returns int
language plpgsql set search_path = public as $$
declare
  n int := 0;
  m int := 0;
  k int := 0;
  r int := 0;
  key_ text;
begin
  if p is null or jsonb_typeof(p) <> 'array' then return 0; end if;
  update seats s set status = 'off'
    from jsonb_array_elements(p) e
   where s.key = e ->> 'key' and e ->> 'status' = 'off' and s.status = 'active';
  get diagnostics n = row_count;
  update seats s set tripped_at = (e ->> 'tripped_at')::timestamptz, tripped_reason = e ->> 'tripped_reason'
    from jsonb_array_elements(p) e
   where s.key = e ->> 'key' and e ->> 'tripped_at' is not null and s.tripped_at is null;
  get diagnostics m = row_count;
  update seats s set night_calls = (e ->> 'night_calls')::smallint
    from jsonb_array_elements(p) e
   where s.key = e ->> 'key' and jsonb_typeof(e -> 'night_calls') = 'number'
     and (e ->> 'night_calls')::numeric between 1 and 40
     and (s.night_calls is null or s.night_calls > (e ->> 'night_calls')::smallint);
  get diagnostics k = row_count;
  for key_ in select s.key from seats s join jsonb_array_elements(p) e on s.key = e ->> 'key'
               where e ->> 'status' = 'retired' and s.origin = 'founder' and s.status <> 'retired' loop
    update seats set status = 'retired' where key = key_;
    perform markos_return_seat_words(key_);
    r := r + 1;
  end loop;
  return n + m + k + r;
end $$;
revoke execute on function markos_keep_seat_controls(jsonb) from public;
grant execute on function markos_keep_seat_controls(jsonb) to service_role;

-- 8. The gap question with the hired seats' names (lib/company/gaps.ts SEAT_OFF_NAMES).
create or replace function markos_gap_question(p_capability text) returns text
language sql immutable set search_path = public as $$
  select case
    when p_capability like 'seat_off:%' then case substr(p_capability, 10)
        when 'gate' then 'Checker' when 'cmo' then 'Marketing' when 'sales' then 'Sales'
        when 'cfo' then 'Money' when 'data' then 'Analytics' when 'cpo' then 'Product'
        when 'cto' then 'Engineering' when 'qa' then 'Quality checks' when 'platform' then 'Platform'
        when 'cx' then 'Customers' when 'designer' then 'Designer' when 'community' then 'Community Manager'
        when 'recruiter' then 'Recruiter' when 'legal' then 'Legal & Compliance' when 'security' then 'Security'
        else substr(p_capability, 10)
      end || ' is off. Turn it back on in its room on Team, or have Myra draft it.'
    else 'No one on the team can ' || case p_capability
      when 'write_code' then 'write and run code'
      when 'legal_filing' then 'file legal papers'
      when 'payments' then 'make payments'
      when 'other_access' then 'get the access this needs'
      when 'calendar' then 'book meetings'
      else replace(p_capability, '_', ' ')
    end || ' yet.'
  end
$$;
revoke execute on function markos_gap_question(text) from public;
grant execute on function markos_gap_question(text) to service_role;
