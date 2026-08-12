import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { app } from "../index.js";
import { assertMigratedTo, closeDb, pool } from "../test/db.js";
import {
  auth,
  post,
  put,
  seedTwoOrgs,
  type OrgFixture,
} from "../test/fixtures.js";
import { RESOURCES } from "./resources.js";

let A: OrgFixture;
let B: OrgFixture;

before(async () => {
  await assertMigratedTo("0006_composite_fks.sql");
  ({ A, B } = await seedTwoOrgs());
});

after(async () => {
  await closeDb();
});

// Resource -> the id in each fixture, for the read/write matrix.
const ID_OF: Record<string, (f: OrgFixture) => number> = {
  companies: (f) => f.company,
  contacts: (f) => f.contact,
  deals: (f) => f.deal,
  tags: (f) => f.tag,
  tasks: (f) => f.task,
  contact_notes: (f) => f.contactNote,
  deal_notes: (f) => f.dealNote,
  sales: (f) => f.admin.saleId,
};

describe("cross-tenant reads", () => {
  it("returns 404 (not 403) for another tenant's record on every resource", async () => {
    for (const [resource, pick] of Object.entries(ID_OF)) {
      const res = await app.request(
        `/api/${resource}/${pick(B)}`,
        auth(A.admin.token),
      );
      // 404 rather than 403 on purpose: a 403 confirms the record exists, which
      // is itself a cross-tenant disclosure.
      assert.equal(
        res.status,
        404,
        `GET /api/${resource}/<org B id> as org A returned ${res.status}`,
      );
    }
  });

  it("lists only the caller's own rows", async () => {
    for (const resource of Object.keys(ID_OF)) {
      const res = await app.request(`/api/${resource}`, auth(A.admin.token));
      assert.equal(res.status, 200);
      const rows = (await res.json()) as Array<{
        id: number;
        organization_id: number;
      }>;

      const foreign = rows.filter((r) => r.organization_id !== A.orgId);
      assert.deepEqual(
        foreign,
        [],
        `/api/${resource} leaked rows from another org`,
      );
    }
  });

  it("does not leak another tenant's rows through activity_log", async () => {
    const res = await app.request("/api/activity_log", auth(A.admin.token));
    assert.equal(res.status, 200);
    const rows = (await res.json()) as Array<{ organization_id: number }>;

    assert.ok(rows.length > 0, "expected org A to have activity");
    assert.ok(rows.every((r) => r.organization_id === A.orgId));
  });
});

describe("the contacts_summary company_name leak", () => {
  // Two INDEPENDENT assertions on purpose. The first proves the write is
  // blocked (migration 0006); the second proves that even if such a row existed,
  // the view no longer exposes it (migration 0005). Testing only one would let a
  // single fix mask the absence of the other.

  it("refuses to create a contact pointing at another tenant's company", async () => {
    const res = await app.request(
      "/api/contacts",
      post(A.admin.token, {
        first_name: "Mallory",
        last_name: "Probe",
        company_id: B.company,
      }),
    );

    // 400, not merely ">= 400": a 500 here would mean the integrity violation
    // is leaking out as an unhandled error instead of a validation failure.
    assert.equal(
      res.status,
      400,
      `cross-tenant company_id should be a client error, got ${res.status}`,
    );
  });

  it("returns a null company_name even when a cross-tenant row exists in the table", async () => {
    // Bypass the API and the foreign key to plant exactly the row an attacker
    // used to be able to create, then read it back through the view.
    await pool.query(
      "alter table public.contacts drop constraint contacts_company_id_fkey",
    );
    let plantedId: number;
    try {
      const { rows } = await pool.query<{ id: number }>(
        `insert into public.contacts (first_name, last_name, organization_id, company_id)
         values ('Planted', 'Row', $1, $2) returning id`,
        [A.orgId, B.company],
      );
      plantedId = rows[0].id;

      const res = await app.request(
        `/api/contacts/${plantedId}`,
        auth(A.admin.token),
      );
      assert.equal(res.status, 200);
      const row = (await res.json()) as { company_name: string | null };

      assert.equal(
        row.company_name,
        null,
        "contacts_summary exposed another tenant's company name",
      );
    } finally {
      await pool.query(
        "delete from public.contacts where first_name = 'Planted'",
      );
      await pool.query(
        `alter table public.contacts add constraint contacts_company_id_fkey
           foreign key (company_id, organization_id)
           references public.companies (id, organization_id)
           on update cascade on delete cascade`,
      );
    }
  });

  it("does not inflate the victim's aggregate counts", async () => {
    const res = await app.request(
      `/api/companies/${B.company}`,
      auth(B.admin.token),
    );
    const row = (await res.json()) as { nb_contacts: number };

    // Org B seeded exactly one contact against its own company.
    assert.equal(row.nb_contacts, 1);
  });
});

describe("cross-tenant writes", () => {
  const SCALAR_CASES: Array<[string, Record<string, unknown>]> = [
    ["contacts", { first_name: "X", last_name: "Y" }],
    ["deals", { name: "X", stage: "opportunity" }],
    ["tasks", { text: "X", type: "None", due_date: "2030-01-01" }],
    ["contact_notes", { text: "X", date: "2030-01-01" }],
    ["deal_notes", { text: "X", date: "2030-01-01" }],
  ];

  it("rejects a foreign parent id on every relational resource", async () => {
    const foreignParent: Record<string, Record<string, number>> = {
      contacts: { company_id: B.company },
      deals: { company_id: B.company },
      tasks: { contact_id: B.contact },
      contact_notes: { contact_id: B.contact },
      deal_notes: { deal_id: B.deal },
    };

    for (const [resource, base] of SCALAR_CASES) {
      const res = await app.request(
        `/api/${resource}`,
        post(A.admin.token, { ...base, ...foreignParent[resource] }),
      );
      assert.equal(
        res.status,
        400,
        `${resource} should reject a cross-tenant parent with 400, got ${res.status}`,
      );
    }
  });

  it("rejects foreign ids inside array columns", async () => {
    // Postgres has no per-element foreign key, so these are checked in crud.ts.
    const cases: Array<[string, Record<string, unknown>]> = [
      ["contacts", { first_name: "T", last_name: "T", tags: [B.tag] }],
      ["deals", { name: "T", stage: "opportunity", contact_ids: [B.contact] }],
      [
        "tasks",
        {
          contact_id: A.contact,
          text: "T",
          type: "None",
          due_date: "2030-01-01",
          mentions: [B.admin.saleId],
        },
      ],
    ];

    for (const [resource, body] of cases) {
      const res = await app.request(
        `/api/${resource}`,
        post(A.admin.token, body),
      );
      assert.equal(
        res.status,
        400,
        `${resource} should reject a cross-tenant array ref with 400, got ${res.status}`,
      );
    }
  });

  it("accepts the same shapes when the references are same-tenant", async () => {
    // The guard must not be so blunt that it breaks legitimate writes.
    const res = await app.request(
      "/api/contacts",
      post(A.admin.token, {
        first_name: "Legit",
        last_name: "Contact",
        company_id: A.company,
        tags: [A.tag],
      }),
    );
    assert.equal(res.status, 201, await res.text());
  });

  it("ignores a client-supplied organization_id on create and update", async () => {
    const created = await app.request(
      "/api/companies",
      post(A.admin.token, { name: "Pinned", organization_id: B.orgId }),
    );
    const row = (await created.json()) as {
      id: number;
      organization_id: number;
    };
    assert.equal(row.organization_id, A.orgId);

    await app.request(
      `/api/companies/${row.id}`,
      put(A.admin.token, { name: "Pinned", organization_id: B.orgId }),
    );
    const { rows } = await pool.query<{ organization_id: number }>(
      "select organization_id from public.companies where id = $1",
      [row.id],
    );
    assert.equal(rows[0].organization_id, A.orgId);
  });

  it("cannot update or delete another tenant's record", async () => {
    const before = await pool.query<{ name: string }>(
      "select name from public.companies where id = $1",
      [B.company],
    );

    const updated = await app.request(
      `/api/companies/${B.company}`,
      put(A.admin.token, { name: "Hijacked" }),
    );
    assert.equal(updated.status, 404);

    const deleted = await app.request(
      `/api/companies/${B.company}`,
      auth(A.admin.token, { method: "DELETE" }),
    );
    assert.equal(deleted.status, 404);

    const after = await pool.query<{ name: string }>(
      "select name from public.companies where id = $1",
      [B.company],
    );
    assert.equal(after.rows[0].name, before.rows[0].name);
  });
});

describe("cascade blast radius", () => {
  it("deleting a company in one tenant leaves the other tenant intact", async () => {
    const countB = async () => {
      const { rows } = await pool.query<{ count: number }>(
        `select (select count(*) from public.contacts where organization_id = $1)
              + (select count(*) from public.deals    where organization_id = $1)
              + (select count(*) from public.tasks    where organization_id = $1) as count`,
        [B.orgId],
      );
      return Number(rows[0].count);
    };
    const before = await countB();

    const res = await app.request(
      `/api/companies/${A.company}`,
      auth(A.admin.token, { method: "DELETE" }),
    );
    assert.ok(res.status < 400, await res.text());

    assert.equal(
      await countB(),
      before,
      "a delete in org A destroyed org B data",
    );
  });
});

describe("filter and sort cannot escape the tenant", () => {
  it("an organization_id filter naming another tenant returns nothing", async () => {
    const filter = encodeURIComponent(
      JSON.stringify({ organization_id: B.orgId }),
    );
    const res = await app.request(
      `/api/contacts?filter=${filter}`,
      auth(A.admin.token),
    );

    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), []);
  });

  it("a hostile sort field does not execute as SQL", async () => {
    const sort = encodeURIComponent(
      JSON.stringify(["organization_id; drop table contacts", "ASC"]),
    );
    const res = await app.request(
      `/api/contacts?sort=${sort}`,
      auth(A.admin.token),
    );

    assert.equal(res.status, 200);
    const { rows } = await pool.query<{ count: number }>(
      "select count(*)::int as count from information_schema.tables where table_name = 'contacts'",
    );
    assert.equal(rows[0].count, 1, "contacts table should still exist");
  });
});

describe("authorization", () => {
  it("a non-admin member cannot overwrite the organization config", async () => {
    const before = await pool.query<{ config: unknown }>(
      "select config from public.organizations where id = $1",
      [A.orgId],
    );

    const res = await app.request(
      "/api/configuration/1",
      put(A.member.token, { config: { title: "Hijacked" } }),
    );
    assert.equal(res.status, 403);

    const after = await pool.query<{ config: unknown }>(
      "select config from public.organizations where id = $1",
      [A.orgId],
    );
    assert.deepEqual(after.rows[0].config, before.rows[0].config);
  });

  it("an admin can update its own organization config, and only its own", async () => {
    const res = await app.request(
      "/api/configuration/1",
      put(A.admin.token, { config: { title: "Alpha CRM" } }),
    );
    assert.equal(res.status, 200);

    const { rows } = await pool.query<{ config: { title?: string } }>(
      "select config from public.organizations where id = $1",
      [B.orgId],
    );
    assert.notEqual(rows[0].config?.title, "Alpha CRM");
  });

  it("a non-superadmin cannot reach the platform admin routes", async () => {
    const res = await app.request(
      "/api/admin/organizations",
      auth(A.admin.token),
    );
    assert.equal(res.status, 403);
  });

  it("rejects requests with no or invalid credentials", async () => {
    assert.equal((await app.request("/api/contacts")).status, 401);
    assert.equal(
      (await app.request("/api/contacts", auth("not-a-token"))).status,
      401,
    );
  });
});

describe("every exposed resource is covered by this suite", () => {
  it("has an id mapping for each entry in RESOURCES", () => {
    // Forces a new resource to be added to the matrix above rather than
    // silently shipping untested.
    const covered = new Set([...Object.keys(ID_OF), "activity_log"]);
    const uncovered = Object.keys(RESOURCES).filter((r) => !covered.has(r));

    assert.deepEqual(uncovered, [], "these resources have no tenancy test");
  });
});

describe("batch write endpoints", () => {
  // These replaced a client-side fan-out of one request per id. They must keep
  // the same tenant guarantees the per-record routes have.
  it("updates many records in one request and returns the affected ids", async () => {
    const created = await Promise.all(
      ["One", "Two", "Three"].map(async (n) => {
        const res = await app.request(
          "/api/companies",
          post(A.admin.token, { name: `Batch ${n}` }),
        );
        return (await res.json()) as { id: number };
      }),
    );
    const ids = created.map((c) => c.id);

    const res = await app.request(
      "/api/companies",
      auth(A.admin.token, {
        method: "PATCH",
        body: JSON.stringify({ ids, data: { sector: "Batched" } }),
      }),
    );

    assert.equal(res.status, 200);
    assert.deepEqual(((await res.json()) as number[]).sort(), [...ids].sort());

    const { rows } = await pool.query<{ count: number }>(
      "select count(*)::int as count from public.companies where id = any($1) and sector = 'Batched'",
      [ids],
    );
    assert.equal(rows[0].count, ids.length);
  });

  it("refuses to update another tenant's records, even mixed with its own", async () => {
    // Creates its own row rather than using the fixture's: an earlier test
    // deletes A.company to check the cascade blast radius, which would leave
    // this "mixed" list containing only the foreign id -- passing while
    // testing nothing.
    const createRes = await app.request(
      "/api/companies",
      post(A.admin.token, { name: "Mixed-batch target" }),
    );
    const own = (await createRes.json()) as { id: number };

    const res = await app.request(
      "/api/companies",
      auth(A.admin.token, {
        method: "PATCH",
        body: JSON.stringify({
          ids: [own.id, B.company],
          data: { sector: "Hijacked" },
        }),
      }),
    );
    assert.equal(res.status, 200);

    // Only A's row is returned, and B's is untouched on disk.
    assert.deepEqual(await res.json(), [own.id]);
    const { rows } = await pool.query<{ sector: string | null }>(
      "select sector from public.companies where id = $1",
      [B.company],
    );
    assert.notEqual(rows[0].sector, "Hijacked");
  });

  it("deletes many records in one request, scoped to the tenant", async () => {
    const created = await Promise.all(
      ["X", "Y"].map(async (n) => {
        const res = await app.request(
          "/api/companies",
          post(A.admin.token, { name: `Doomed ${n}` }),
        );
        return (await res.json()) as { id: number };
      }),
    );
    const ids = created.map((c) => c.id);

    const res = await app.request(
      "/api/companies",
      auth(A.admin.token, {
        method: "DELETE",
        body: JSON.stringify({ ids: [...ids, B.company] }),
      }),
    );
    assert.equal(res.status, 200);
    assert.deepEqual(((await res.json()) as number[]).sort(), [...ids].sort());

    // B's company survived being named in another tenant's delete.
    const { rows } = await pool.query<{ count: number }>(
      "select count(*)::int as count from public.companies where id = $1",
      [B.company],
    );
    assert.equal(rows[0].count, 1);
  });

  it("rejects an empty or missing id list rather than touching every row", async () => {
    for (const body of [{}, { ids: [] }]) {
      const res = await app.request(
        "/api/companies",
        auth(A.admin.token, { method: "PATCH", body: JSON.stringify(body) }),
      );
      assert.equal(res.status, 400, `body ${JSON.stringify(body)}`);
    }
  });
});

describe("deal unarchive endpoint", () => {
  it("clears archived_at and puts the deal at the top of its stage", async () => {
    const createRes = await app.request(
      "/api/deals",
      post(A.admin.token, {
        name: "Archived deal",
        stage: "opportunity",
        archived_at: "2030-01-01",
        index: 7,
      }),
    );
    const archived = (await createRes.json()) as { id: number };

    const res = await app.request(
      `/api/deals/${archived.id}/unarchive`,
      post(A.admin.token, {}),
    );
    assert.equal(res.status, 200);

    const row = (await res.json()) as {
      archived_at: string | null;
      index: number;
    };
    assert.equal(row.archived_at, null);
    assert.equal(row.index, 0);
  });

  it("will not unarchive another tenant's deal", async () => {
    const res = await app.request(
      `/api/deals/${B.deal}/unarchive`,
      post(A.admin.token, {}),
    );
    assert.equal(res.status, 404);
  });
});

describe("list column narrowing", () => {
  // Creates its own contact. An earlier test deletes A.company to check the
  // cascade blast radius, and that cascade takes A's contacts with it -- so
  // anything relying on the seeded contact here would run against an empty
  // tenant and pass or fail for the wrong reason.
  let contactId: number;
  before(async () => {
    const res = await app.request(
      "/api/contacts",
      post(A.admin.token, {
        first_name: "Narrow",
        last_name: "Target",
        title: "Tester",
        background: "some background prose",
        email_jsonb: [{ email: "narrow@alpha.test", type: "Work" }],
        phone_jsonb: [{ number: "0123456789", type: "Work" }],
      }),
    );
    contactId = ((await res.json()) as { id: number }).id;
  });

  // The FTS columns are jsonb_path_query_array(...)::text of the whole email
  // and phone arrays, re-serialised on every row of every contacts page. They
  // exist only as ILIKE targets for `q` search; no client reads them.
  it("omits the derived search columns from list responses", async () => {
    const res = await app.request("/api/contacts", auth(A.admin.token));
    assert.equal(res.status, 200);
    const rows = (await res.json()) as Record<string, unknown>[];

    assert.ok(rows.length > 0, "expected contacts to list");
    for (const row of rows) {
      assert.ok(
        !("email_fts" in row),
        "email_fts should not be sent to clients",
      );
      assert.ok(
        !("phone_fts" in row),
        "phone_fts should not be sent to clients",
      );
    }
  });

  it("still returns the columns the list and the CSV export render", async () => {
    const res = await app.request("/api/contacts", auth(A.admin.token));
    const [row] = (await res.json()) as Record<string, unknown>[];

    // Narrowing must not cost the export its fields: it fetches through this
    // same endpoint and needs far more than the table shows.
    for (const column of [
      "id",
      "first_name",
      "last_name",
      "title",
      "company_id",
      "company_name",
      "email_jsonb",
      "phone_jsonb",
      "background",
      "tags",
      "status",
      "last_seen",
      "nb_tasks",
      "organization_id",
    ]) {
      assert.ok(column in row, `${column} must still be returned`);
    }
  });

  it("keeps full-text search working through the omitted columns", async () => {
    // The columns are gone from the SELECT, not from the WHERE.
    const filter = encodeURIComponent(
      JSON.stringify({ "@or": { "email_fts@ilike": "alpha" } }),
    );
    const res = await app.request(
      `/api/contacts?filter=${filter}`,
      auth(A.admin.token),
    );

    assert.equal(res.status, 200, await res.text());
  });

  it("returns every column from getRecord, which detail views need", async () => {
    const res = await app.request(
      `/api/contacts/${contactId}`,
      auth(A.admin.token),
    );
    const row = (await res.json()) as Record<string, unknown>;

    assert.ok("email_fts" in row, "getRecord is not narrowed");
  });
});

describe("null-aware filter operators", () => {
  // The archived-deals dialog asks for `archived_at@not.is: null`. Before
  // `not.is` was a known operator the whole key fell through as a column name
  // and the request 400'd, so that list was not slow -- it never loaded.
  let archivedId: number;
  let openId: number;
  before(async () => {
    const archived = await app.request(
      "/api/deals",
      post(A.admin.token, {
        name: "Archived deal",
        stage: "opportunity",
        archived_at: new Date().toISOString(),
      }),
    );
    archivedId = ((await archived.json()) as { id: number }).id;

    const open = await app.request(
      "/api/deals",
      post(A.admin.token, { name: "Open deal", stage: "opportunity" }),
    );
    openId = ((await open.json()) as { id: number }).id;
  });

  it("selects only archived deals for archived_at@not.is null", async () => {
    const filter = encodeURIComponent(
      JSON.stringify({ "archived_at@not.is": null }),
    );
    const res = await app.request(
      `/api/deals?filter=${filter}`,
      auth(A.admin.token),
    );

    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    const ids = (body as { id: number }[]).map((d) => d.id);
    assert.ok(ids.includes(archivedId), "archived deal should be listed");
    assert.ok(!ids.includes(openId), "open deal should not be listed");
  });

  it("selects only open deals for archived_at@is null", async () => {
    const filter = encodeURIComponent(
      JSON.stringify({ "archived_at@is": null }),
    );
    const res = await app.request(
      `/api/deals?filter=${filter}`,
      auth(A.admin.token),
    );

    const ids = ((await res.json()) as { id: number }[]).map((d) => d.id);
    assert.ok(ids.includes(openId), "open deal should be listed");
    assert.ok(!ids.includes(archivedId), "archived deal should not be listed");
  });

  it("no longer treats `is: false` on a timestamp as `is null`", async () => {
    // `is` used to ignore its value, so `@is: false` silently meant "is null"
    // -- a filter asking for false rows returned the null ones instead. It is
    // now a 400 rather than either a wrong answer or a Postgres type error
    // leaking out as a 500.
    const filter = encodeURIComponent(
      JSON.stringify({ "archived_at@is": false }),
    );
    const res = await app.request(
      `/api/deals?filter=${filter}`,
      auth(A.admin.token),
    );

    assert.equal(res.status, 400, await res.text());
  });

  it("applies a boolean `is` to an actual boolean column", async () => {
    const filter = encodeURIComponent(JSON.stringify({ "disabled@is": false }));
    const res = await app.request(
      `/api/sales?filter=${filter}`,
      auth(A.admin.token),
    );

    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    for (const sale of body as { disabled: boolean }[]) {
      assert.equal(sale.disabled, false);
    }
  });

  it("composes null checks inside @or, as the task list needs", async () => {
    // The task list wants "not done, OR done within the last few minutes" in
    // one query rather than fetching every task ever completed and filtering
    // client-side.
    const done = await app.request(
      "/api/tasks",
      post(A.admin.token, {
        text: "Long done",
        type: "Call",
        contact_id: A.contact,
        due_date: "2024-01-01",
        done_date: "2024-01-02T00:00:00.000Z",
      }),
    );
    const longDoneId = ((await done.json()) as { id: number }).id;

    const filter = encodeURIComponent(
      JSON.stringify({
        "@or": {
          "done_date@is": null,
          "done_date@gte": new Date(Date.now() - 5 * 60 * 1000).toISOString(),
        },
      }),
    );
    const res = await app.request(
      `/api/tasks?filter=${filter}`,
      auth(A.admin.token),
    );

    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    const ids = (body as { id: number }[]).map((t) => t.id);
    assert.ok(
      !ids.includes(longDoneId),
      "a task completed long ago should not be fetched at all",
    );
  });

  it("still rejects an unknown operator rather than treating it as a column", async () => {
    const filter = encodeURIComponent(
      JSON.stringify({ "archived_at@bogus": null }),
    );
    const res = await app.request(
      `/api/deals?filter=${filter}`,
      auth(A.admin.token),
    );

    assert.equal(res.status, 400);
  });
});

describe("distinct values endpoint", () => {
  it("returns the distinct values in use, scoped to the caller's tenant", async () => {
    await app.request(
      "/api/deals",
      post(A.admin.token, {
        name: "A stage deal",
        stage: "won",
        category: "ui-design",
      }),
    );
    await app.request(
      "/api/deals",
      post(B.admin.token, {
        name: "B stage deal",
        stage: "lost",
        category: "copywriting",
      }),
    );

    const res = await app.request(
      "/api/deals/distinct?columns=stage,category",
      auth(A.admin.token),
    );

    const body = (await res.json()) as Record<string, string[]>;
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.ok(body.stage.includes("won"), "own stage should be reported");
    assert.ok(
      !body.stage.includes("lost"),
      "another tenant's stage must not leak through the aggregate",
    );
    assert.ok(!body.category.includes("copywriting"));
  });

  it("deduplicates rather than returning one entry per row", async () => {
    for (const name of ["dup one", "dup two"]) {
      await app.request(
        "/api/deals",
        post(A.admin.token, { name, stage: "won", category: "ui-design" }),
      );
    }
    const res = await app.request(
      "/api/deals/distinct?columns=stage",
      auth(A.admin.token),
    );
    const { stage } = (await res.json()) as { stage: string[] };
    assert.equal(
      stage.filter((value) => value === "won").length,
      1,
      "each value should appear once",
    );
  });

  it("rejects a column that does not exist", async () => {
    const res = await app.request(
      "/api/deals/distinct?columns=stage,not_a_column",
      auth(A.admin.token),
    );
    assert.equal(res.status, 400);
  });

  it("rejects an empty column list", async () => {
    const res = await app.request("/api/deals/distinct", auth(A.admin.token));
    assert.equal(res.status, 400);
  });

  it("requires authentication", async () => {
    const res = await app.request("/api/deals/distinct?columns=stage");
    assert.equal(res.status, 401);
  });
});
