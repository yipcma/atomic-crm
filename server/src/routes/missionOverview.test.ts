import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { app } from "../index.js";
import { closeDb } from "../test/db.js";
import { auth, post, seedTwoOrgs, type OrgFixture } from "../test/fixtures.js";
import type { MissionOverview } from "../services/missionOverview.js";

let A: OrgFixture;
let B: OrgFixture;

before(async () => {
  ({ A, B } = await seedTwoOrgs());
});

after(async () => {
  await closeDb();
});

const overview = async (token: string) => {
  const res = await app.request("/api/mission_overview", auth(token));
  assert.equal(res.status, 200);
  return (await res.json()) as MissionOverview;
};

const total = (o: MissionOverview) =>
  o.pipeline.reduce((sum, row) => sum + row.count, 0);

describe("mission overview", () => {
  it("counts deals by pillar and stage and lists deals closing soon", async () => {
    const before = await overview(A.admin.token);
    const created = await app.request(
      "/api/deals",
      post(A.admin.token, {
        name: "Overview deal",
        company_id: A.company,
        stage: "opportunity",
        pillar: "water",
        amount: 500,
        expected_closing_date: "2000-01-01",
      }),
    );
    assert.equal(created.status, 201);
    const { id } = (await created.json()) as { id: number };

    const after = await overview(A.admin.token);

    assert.equal(total(after), total(before) + 1);
    const cell = after.pipeline.find(
      (r) => r.pillar === "water" && r.stage === "opportunity",
    );
    assert.ok(cell && cell.amount >= 500);
    assert.ok(after.closing_soon.some((d) => d.id === id));
  });

  it("leaves confidential deals out for people who cannot open them", async () => {
    const created = await app.request(
      "/api/deals",
      post(A.admin.token, {
        name: "Hidden from member",
        company_id: A.company,
        stage: "opportunity",
        pillar: "secret-pillar",
        confidential: true,
        expected_closing_date: "2000-01-01",
      }),
    );
    const { id } = (await created.json()) as { id: number };

    const asAdmin = await overview(A.admin.token);
    const asMember = await overview(A.member.token);

    assert.ok(asAdmin.closing_soon.some((d) => d.id === id));
    assert.ok(!asMember.closing_soon.some((d) => d.id === id));
    assert.ok(!asMember.pipeline.some((r) => r.pillar === "secret-pillar"));
  });

  it("never mixes in another organization's deals", async () => {
    const bBefore = await overview(B.admin.token);
    await app.request(
      "/api/deals",
      post(A.admin.token, {
        name: "Only in A",
        company_id: A.company,
        stage: "opportunity",
      }),
    );

    const bAfter = await overview(B.admin.token);

    assert.equal(total(bAfter), total(bBefore));
  });
});
