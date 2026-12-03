import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { app } from "../index.js";
import { closeDb } from "../test/db.js";
import {
  auth,
  post,
  put,
  seedTwoOrgs,
  type Actor,
  type OrgFixture,
} from "../test/fixtures.js";

let A: OrgFixture;
const PASSWORD = "correct horse battery staple";

before(async () => {
  ({ A } = await seedTwoOrgs());
});

after(async () => {
  await closeDb();
});

async function json<T>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

async function newUser(
  email: string,
  extra: Record<string, unknown> = {},
): Promise<Actor> {
  const created = await app.request(
    "/api/users",
    post(A.admin.token, {
      email,
      first_name: "T",
      last_name: "User",
      role: "contributor",
      ...extra,
    }),
  );
  assert.equal(created.status, 201);
  const { data, invite_token } = await json<{
    data: { id: number };
    invite_token: string;
  }>(created);
  const set = await app.request(
    "/api/auth/set-password",
    post("", { token: invite_token, password: PASSWORD }),
  );
  const { access_token } = await json<{ access_token: string }>(set);
  return { saleId: data.id, email, token: access_token };
}

async function newDeal(token: string, extra: Record<string, unknown>) {
  const res = await app.request(
    "/api/deals",
    post(token, {
      name: "Mission deal",
      company_id: A.company,
      stage: "opportunity",
      ...extra,
    }),
  );
  assert.equal(res.status, 201);
  return (await json<{ id: number }>(res)).id;
}

const ids = async (token: string, path: string) =>
  (await json<{ id: number }[]>(await app.request(path, auth(token)))).map(
    (r) => r.id,
  );

describe("confidential deals", () => {
  it("hide from other contributors everywhere, but not from admin, owner or listed viewers", async () => {
    const owner = await newUser("owner1@test.dev");
    const outsider = await newUser("outsider1@test.dev");
    const listed = await newUser("listed1@test.dev");
    const dealId = await newDeal(owner.token, {
      name: "Zebra secret",
      confidential: true,
      visible_to: [listed.saleId],
    });
    const note = await app.request(
      "/api/deal_notes",
      post(owner.token, {
        deal_id: dealId,
        text: "zebra note",
        date: new Date().toISOString(),
      }),
    );
    assert.equal(note.status, 201);

    assert.ok(!(await ids(outsider.token, "/api/deals")).includes(dealId));
    assert.equal(
      (await app.request(`/api/deals/${dealId}`, auth(outsider.token))).status,
      404,
    );
    assert.deepEqual(
      await ids(outsider.token, `/api/deal_notes?filter={"deal_id":${dealId}}`),
      [],
    );
    const search = await json<{ title: string }[]>(
      await app.request("/api/global_search?q=zebra", auth(outsider.token)),
    );
    assert.deepEqual(search, []);
    const feed = JSON.stringify(
      await json<unknown>(
        await app.request("/api/activity_log", auth(outsider.token)),
      ),
    );
    assert.ok(!feed.includes("Zebra secret"));

    for (const viewer of [A.admin, owner, listed]) {
      assert.ok((await ids(viewer.token, "/api/deals")).includes(dealId));
    }
  });

  it("refuses notes on a deal the caller cannot see", async () => {
    const owner = await newUser("owner2@test.dev");
    const outsider = await newUser("outsider2@test.dev");
    const dealId = await newDeal(owner.token, { confidential: true });

    const res = await app.request(
      "/api/deal_notes",
      post(outsider.token, {
        deal_id: dealId,
        text: "sneaky",
        date: new Date().toISOString(),
      }),
    );

    assert.equal(res.status, 400);
  });

  it("lets only an admin or the owner change who sees a deal", async () => {
    const owner = await newUser("owner3@test.dev");
    const peer = await newUser("peer3@test.dev");
    const dealId = await newDeal(owner.token, {});

    const byPeer = await app.request(
      `/api/deals/${dealId}`,
      put(peer.token, { confidential: true }),
    );
    const byOwner = await app.request(
      `/api/deals/${dealId}`,
      put(owner.token, { confidential: true }),
    );

    assert.equal(byPeer.status, 403);
    assert.equal(byOwner.status, 200);
  });
});

describe("pillar scope", () => {
  it("limits a scoped user to deals in their pillars and leaves others unrestricted", async () => {
    const lead = await newUser("lead@test.dev", { pillars: ["water"] });
    const open = await newUser("open@test.dev");
    const water = await newDeal(A.admin.token, { pillar: "water" });
    const energy = await newDeal(A.admin.token, { pillar: "energy" });

    const leadSees = await ids(lead.token, "/api/deals");
    const openSees = await ids(open.token, "/api/deals");

    assert.ok(leadSees.includes(water));
    assert.ok(!leadSees.includes(energy));
    assert.ok(openSees.includes(water) && openSees.includes(energy));
  });

  it("only admins can set a user's pillars", async () => {
    const member = await newUser("member5@test.dev");

    const res = await app.request("/api/users", {
      ...auth(member.token),
      method: "PATCH",
      body: JSON.stringify({ sales_id: member.saleId, pillars: ["water"] }),
    });

    assert.equal(res.status, 403);
  });
});

describe("stage gates", () => {
  it("blocks a deal from entering a stage until required fields are filled", async () => {
    await app.request("/api/configuration/1", {
      ...auth(A.admin.token),
      method: "PUT",
      body: JSON.stringify({
        config: { stageGates: { won: ["amount", "pillar"] } },
      }),
    });
    const dealId = await newDeal(A.admin.token, { pillar: "water" });

    const blocked = await app.request(
      `/api/deals/${dealId}`,
      put(A.admin.token, { stage: "won" }),
    );
    const allowed = await app.request(
      `/api/deals/${dealId}`,
      put(A.admin.token, { stage: "won", amount: 5000 }),
    );

    assert.equal(blocked.status, 422);
    assert.match((await json<{ message: string }>(blocked)).message, /amount/);
    assert.equal(allowed.status, 200);
  });
});

describe("company deal counts", () => {
  it("do not reveal deals the viewer cannot see", async () => {
    const owner = A.admin;
    const outsider = A.member;
    const before = await json<{ nb_deals: number }>(
      await app.request(`/api/companies/${A.company}`, auth(outsider.token)),
    );
    const adminBefore = await json<{ nb_deals: number }>(
      await app.request(`/api/companies/${A.company}`, auth(A.admin.token)),
    );
    await newDeal(owner.token, { confidential: true });

    const asOutsider = await json<{ nb_deals: number }>(
      await app.request(`/api/companies/${A.company}`, auth(outsider.token)),
    );
    const asAdmin = await json<{ nb_deals: number }>(
      await app.request(`/api/companies/${A.company}`, auth(A.admin.token)),
    );

    assert.equal(asOutsider.nb_deals, before.nb_deals);
    assert.equal(asAdmin.nb_deals, adminBefore.nb_deals + 1);
  });
});
