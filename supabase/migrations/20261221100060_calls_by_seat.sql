-- Slice 3b-3: whose AI calls are whose (Team's "today: n AI calls").
--
-- A call made inside a seat run (llm_calls.run_id -> agent_runs.seat) counts toward that seat,
-- whatever agent made it: a nested call by the research agent inside a Marketing task is
-- Marketing's. A call with no seat run (a marketing run, the morning brief) is counted by its
-- agent, as before (lib/ui/team.ts seatForAgent). A function only: restores are unchanged.
create or replace function markos_calls_by_seat(p_since timestamptz, p_until timestamptz)
returns table (seat text, agent text, n bigint)
language sql stable set search_path = public as $$
  select r.seat, c.agent, count(*)
    from llm_calls c
    left join agent_runs r on r.id = c.run_id and r.run_type like 'seat:%'
   where c.created_at >= p_since and c.created_at <= p_until
   group by r.seat, c.agent
$$;
revoke execute on function markos_calls_by_seat(timestamptz, timestamptz) from public;
grant execute on function markos_calls_by_seat(timestamptz, timestamptz) to service_role;
