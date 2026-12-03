import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { app } from "../index.js";
import { pool, closeDb } from "../test/db.js";
import {
  auth,
  post,
  put,
  seedTwoOrgs,
  type OrgFixture,
} from "../test/fixtures.js";

let A: OrgFixture;
let B: OrgFixture;

before(async () => {
  ({ A, B } = await seedTwoOrgs());
});

after(async () => {
  await closeDb();
});

interface Entry {
  action: string;
  resource: string | null;
  record_id: string | null;
  actor_sale_id: number | null;
  detail: Record<string, unknown>;
}

async function entries(token: string): Promise<Entry[]> {
  const res = await app.request("/api/audit_log?limit=200", auth(token));
  assert.equal(res.status, 200);
  return ((await res.json()) as { data: Entry[] }).data;
}

describe("audit log", () => {
  it("records who changed a record and which fields, never the values", async () => {
    await app.request(
      `/api/contacts/${A.contact}`,
      put(A.member.token, { first_name: "Secret-Name" }),
    );

    const log = await entries(A.admin.token);

    const hit = log.find(
      (e) => e.action === "update" && e.record_id === String(A.contact),
    );
    assert.equal(hit?.actor_sale_id, A.member.saleId);
    assert.deepEqual(hit?.detail, { fields: ["first_name"] });
    assert.ok(!JSON.stringify(log).includes("Secret-Name"));
  });

  it("records creates, deletes and role changes", async () => {
    const created = await app.request(
      "/api/tags",
      post(A.admin.token, { name: "audit-me", color: "#fff" }),
    );
    const { id } = (await created.json()) as { id: number };
    await app.request(
      `/api/tags/${id}`,
      auth(A.admin.token, { method: "DELETE" }),
    );
    await app.request("/api/users", {
      ...auth(A.admin.token),
      method: "PATCH",
      body: JSON.stringify({ sales_id: A.member.saleId, role: "viewer" }),
    });

    const actions = (await entries(A.admin.token)).map(
      (e) => `${e.action}:${e.resource}`,
    );

    assert.ok(actions.includes("create:tags"));
    assert.ok(actions.includes("delete:tags"));
    assert.ok(actions.includes("user.update:sales"));
  });

  it("is visible to admins of that organization only", async () => {
    const asMember = await app.request("/api/audit_log", auth(A.member.token));
    const otherOrg = await entries(B.admin.token);

    assert.equal(asMember.status, 403);
    assert.ok(otherOrg.every((e) => e.actor_sale_id !== A.admin.saleId));
  });

  it("cannot be edited or deleted, even directly in the database", async () => {
    await assert.rejects(
      pool.query("update public.audit_log set action = 'x'"),
      /append-only/,
    );
    await assert.rejects(
      pool.query("delete from public.audit_log"),
      /append-only/,
    );
  });
});
