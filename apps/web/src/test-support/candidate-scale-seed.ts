import { eq, sql } from "drizzle-orm";

import { db, jobs } from "@harly/db";

import { createPipelineFixture, type PipelineFixture } from "./pipeline-fixture";

/**
 * A large synthetic workspace: by default 50,000 candidates, 80,000
 * applications over 10 jobs, tags on every tenth person. Set-based inserts, so
 * it takes seconds. Every value is generated.
 */
export async function createCandidateScaleSeed({
  people = 50_000,
  extra = 30_000,
}: { people?: number; extra?: number } = {}): Promise<PipelineFixture & { jobIds: string[] }> {
  const fx = await createPipelineFixture();
  const jobIds = [fx.jobId];
  for (let n = 1; n < 10; n += 1) jobIds.push((await fx.addJob()).jobId);
  const ws = fx.workspaceId;
  for (const [n, id] of jobIds.entries()) {
    await db
      .update(jobs)
      .set({ title: `Scale job ${n}`, department: n % 2 ? "Sales" : "Engineering" })
      .where(eq(jobs.id, id));
  }

  await db.execute(sql`
    insert into candidates (workspace_id, first_name, last_name, email, headline, location, skills, last_activity_at, created_at, updated_at)
    select ${ws}, (array['Ada','Grace','Alan','Edsger','Barbara','Ken','Radia','Linus'])[1 + n % 8],
      'Person' || n, 'person' || n || '@example.test', 'Synthetic profile ' || (n % 97),
      (array['Madrid','Berlin','Lima','Oslo'])[1 + n % 4],
      jsonb_build_array((array['sql','go','rust','design'])[1 + n % 4]),
      now() - make_interval(secs => (n / 3) * 60), now() - make_interval(secs => n * 60),
      now() - make_interval(secs => (n / 3) * 60)
    from generate_series(1, ${people}::int) n
  `);
  // One application each, then a second on another job for the first \`extra\`.
  const jobList = sql`array[${sql.join(jobIds.map((id) => sql`${id}`), sql`, `)}]::uuid[]`;
  for (const [offset, limit] of [[0, people], [1, extra]] as const) {
    await db.execute(sql`
      with numbered as (
        select id, substring(email from 'person([0-9]+)@')::int as n from candidates where workspace_id = ${ws}
      ),
      placed as (
        select id, n, (${jobList})[1 + (n + ${offset}::int * 3) % 10] as job_id from numbered where n <= ${limit}::int
      )
      insert into applications (workspace_id, candidate_id, job_id, current_stage_id, status, source, applied_at, created_at)
      select ${ws}, p.id, p.job_id, s.id,
        case when s.kind in ('hired','rejected','withdrawn') then s.kind::text::application_status else 'active' end,
        (array['career_page','referral','sourced'])[1 + p.n % 3],
        now() - make_interval(secs => p.n * 90 + ${offset}::int * 86400), now() - make_interval(secs => p.n * 90)
      from placed p
      join lateral (
        select id, kind from job_stages where job_id = p.job_id and kind is not null
        order by "order" offset (p.n % 6) limit 1
      ) s on true
    `);
  }
  await db.execute(sql`
    insert into candidate_tags (workspace_id, candidate_id, label)
    select workspace_id, id, case when random() < 0.5 then 'priority' else 'follow' end
    from candidates where workspace_id = ${ws} and substring(email from 'person([0-9]+)@')::int % 10 = 0
  `);
  await db.execute(sql`analyze candidates, applications, candidate_tags, jobs, job_stages, job_hiring_team`);
  return { ...fx, jobIds };
}
