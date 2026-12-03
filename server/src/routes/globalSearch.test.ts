import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { app } from "../index.js";
import { assertMigratedTo, closeDb } from "../test/db.js";
import {
  auth,
  put,
  seedTwoOrgs,
  type OrgFixture,
} from "../test/fixtures.js";

let A: OrgFixture;
let B: OrgFixture;

before(async () => {
  await assertMigratedTo("0008_tag_delete_cleanup.sql");
  ({ A, B } = await seedTwoOrgs());
});

after(async () => {
  await closeDb();
});

type Result = { resource: string; record_id: number; title: string | null };

async function search(token: string, q: string, extra = ""): Promise<Result[]> {
  const res = await app.request(
    `/api/global_search?q=${encodeURIComponent(q)}${extra}`,
    auth(token),
  );
  assert.equal(res.status, 200);
  return (await res.json()) as Result[];
}

describe("global search", () => {
  it("finds the caller's records by the start of any word", async () => {
    const results = await search(A.admin.token, "hold");

    assert.deepEqual(
      results.map((r) => [r.resource, r.record_id]),
      [["companies", A.company]],
    );
  });

  it("never returns another organization's records", async () => {
    // Both orgs have one record of every kind with a slug in its name.
    const asA = await search(A.admin.token, "bravo");
    const asB = await search(B.admin.token, "alpha");

    assert.deepEqual(asA, []);
    assert.deepEqual(asB, []);
  });

  it("requires every query word to match", async () => {
    const both = await search(A.admin.token, "alpha holdings");
    const mismatch = await search(A.admin.token, "alpha zzzz");

    assert.equal(both.length, 1);
    assert.deepEqual(mismatch, []);
  });

  it("does not match the middle of a word", async () => {
    const results = await search(A.admin.token, "oldings");

    assert.deepEqual(results, []);
  });

  it("limits the search to the requested resources", async () => {
    const results = await search(A.admin.token, "alpha", "&resources=deals");

    assert.deepEqual(
      results.map((r) => r.resource),
      ["deals"],
    );
  });

  it("leaves out archived deals and finished tasks", async () => {
    const archive = await app.request(
      `/api/deals/${A.deal}`,
      put(A.admin.token, { archived_at: new Date().toISOString() }),
    );
    assert.equal(archive.status, 200);
    const done = await app.request(
      `/api/tasks/${A.task}`,
      put(A.admin.token, { done_date: new Date().toISOString() }),
    );
    assert.equal(done.status, 200);

    const results = await search(A.admin.token, "alpha");

    assert.ok(!results.some((r) => r.resource === "deals"));
    assert.ok(!results.some((r) => r.resource === "tasks"));
    assert.ok(!results.some((r) => r.resource === "deal_notes"));
  });

  it("returns nothing for a query without letters or digits", async () => {
    assert.deepEqual(await search(A.admin.token, "  ... "), []);
  });

  it("rejects an unknown resource", async () => {
    const res = await app.request(
      "/api/global_search?q=alpha&resources=sales",
      auth(A.admin.token),
    );

    assert.equal(res.status, 400);
  });

  it("rejects a request without a token", async () => {
    const res = await app.request("/api/global_search?q=alpha");

    assert.equal(res.status, 401);
  });
});

describe("deal categories and tag cleanup", () => {
  it("filters deals by overlapping categories", async () => {
    await app.request(
      `/api/deals/${A.deal}`,
      put(A.admin.token, { archived_at: null, categories: ["web", "print"] }),
    );
    const filter = (value: string) =>
      encodeURIComponent(JSON.stringify({ "categories@ov": value }));

    const hit = await app.request(
      `/api/deals?filter=${filter('{"print","other"}')}`,
      auth(A.admin.token),
    );
    const miss = await app.request(
      `/api/deals?filter=${filter('{"other"}')}`,
      auth(A.admin.token),
    );

    assert.equal(((await hit.json()) as unknown[]).length, 1);
    assert.deepEqual(await miss.json(), []);
  });

  it("removes a deleted tag from contacts of the same organization only", async () => {
    await app.request(
      `/api/contacts/${A.contact}`,
      put(A.admin.token, { tags: [A.tag] }),
    );
    // Org B's tag has the same id position in its own sequence; tag it too.
    await app.request(
      `/api/contacts/${B.contact}`,
      put(B.admin.token, { tags: [B.tag] }),
    );

    const del = await app.request(`/api/tags/${A.tag}`, {
      ...auth(A.admin.token),
      method: "DELETE",
    });
    assert.equal(del.status, 200);

    const a = (await (
      await app.request(`/api/contacts/${A.contact}`, auth(A.admin.token))
    ).json()) as { tags: number[] };
    const b = (await (
      await app.request(`/api/contacts/${B.contact}`, auth(B.admin.token))
    ).json()) as { tags: number[] };
    assert.deepEqual(a.tags, []);
    assert.deepEqual(b.tags.map(Number), [B.tag]);
  });
});
