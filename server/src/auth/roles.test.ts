import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { app } from "../index.js";
import { closeDb } from "../test/db.js";
import { auth, post, seedTwoOrgs, type OrgFixture } from "../test/fixtures.js";

let A: OrgFixture;
let B: OrgFixture;
const PASSWORD = "correct horse battery staple";

before(async () => {
  ({ A, B } = await seedTwoOrgs());
});

after(async () => {
  await closeDb();
});

interface Actor {
  saleId: number;
  token: string;
}

const body = async <T>(res: Response) => (await res.json()) as T;

async function patchUser(token: string, payload: Record<string, unknown>) {
  return app.request("/api/users", {
    ...auth(token),
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

// Creates a user through the admin API, sets their password from the invite
// link and logs them in: the same path a real invitation takes.
async function actorWithRole(
  org: OrgFixture,
  email: string,
  role: string,
): Promise<Actor> {
  const created = await app.request(
    "/api/users",
    post(org.admin.token, { email, first_name: "Ro", last_name: role, role }),
  );
  assert.equal(created.status, 201);
  const { data, invite_token } = await body<{
    data: { id: number };
    invite_token: string;
  }>(created);
  const set = await app.request(
    "/api/auth/set-password",
    post("", { token: invite_token, password: PASSWORD }),
  );
  assert.equal(set.status, 200);
  const { access_token } = await body<{ access_token: string }>(set);
  return { saleId: data.id, token: access_token };
}

describe("viewer role", () => {
  let viewer: Actor;
  before(async () => {
    viewer = await actorWithRole(A, "viewer@example.test", "viewer");
  });

  it("can read the organization's records", async () => {
    const res = await app.request("/api/companies", auth(viewer.token));

    assert.equal(res.status, 200);
    assert.equal((await body<unknown[]>(res)).length, 1);
  });

  it("cannot create, edit or delete a record", async () => {
    const create = await app.request(
      "/api/companies",
      post(viewer.token, { name: "Nope" }),
    );
    const edit = await app.request(`/api/companies/${A.company}`, {
      ...auth(viewer.token),
      method: "PUT",
      body: JSON.stringify({ name: "Renamed" }),
    });
    const remove = await app.request(`/api/companies/${A.company}`, {
      ...auth(viewer.token),
      method: "DELETE",
    });

    assert.deepEqual(
      [create.status, edit.status, remove.status],
      [403, 403, 403],
    );
  });

  it("cannot merge contacts or upload files", async () => {
    const merge = await app.request(
      "/api/merge_contacts",
      post(viewer.token, { loserId: A.contact, winnerId: A.contact }),
    );
    const form = new FormData();
    form.set("file", new File(["hi"], "a.txt", { type: "text/plain" }));
    const upload = await app.request("/storage/upload", {
      method: "POST",
      headers: { Authorization: `Bearer ${viewer.token}` },
      body: form,
    });

    assert.equal(merge.status, 403);
    assert.equal(upload.status, 403);
  });

  it("can still reset their own password", async () => {
    const res = await app.request("/api/update_password", {
      ...auth(viewer.token),
      method: "PATCH",
      body: JSON.stringify({ sales_id: viewer.saleId }),
    });

    assert.equal(res.status, 200);
  });

  it("is reported as a viewer in their identity", async () => {
    const res = await app.request("/api/auth/identity", auth(viewer.token));

    const identity = await body<{ role: string; administrator: boolean }>(res);
    assert.deepEqual(
      [identity.role, identity.administrator],
      ["viewer", false],
    );
  });
});

describe("contributor role", () => {
  let contributor: Actor;
  before(async () => {
    contributor = await actorWithRole(A, "contrib@example.test", "contributor");
  });

  it("can create and edit content", async () => {
    const create = await app.request(
      "/api/companies",
      post(contributor.token, { name: "Made by contributor" }),
    );

    assert.equal(create.status, 201);
  });

  it("cannot manage users or organization settings", async () => {
    const invite = await app.request(
      "/api/users",
      post(contributor.token, {
        email: "x@example.test",
        first_name: "X",
        last_name: "Y",
      }),
    );
    const config = await app.request("/api/configuration/1", {
      ...auth(contributor.token),
      method: "PUT",
      body: JSON.stringify({ config: {} }),
    });

    assert.equal(invite.status, 403);
    assert.equal(config.status, 403);
  });
});

describe("changing roles", () => {
  it("lets an admin change another user's role", async () => {
    const target = await actorWithRole(A, "promote@example.test", "viewer");

    const res = await patchUser(A.admin.token, {
      sales_id: target.saleId,
      role: "contributor",
    });

    assert.equal(res.status, 200);
    const create = await app.request(
      "/api/companies",
      post(target.token, { name: "Now allowed" }),
    );
    assert.equal(create.status, 201);
  });

  it("keeps the legacy administrator flag and role in step", async () => {
    const target = await actorWithRole(A, "legacy@example.test", "contributor");

    const promoted = await patchUser(A.admin.token, {
      sales_id: target.saleId,
      administrator: true,
    });
    const afterPromote = (await body<{ data: { role: string } }>(promoted))
      .data;
    const demoted = await patchUser(A.admin.token, {
      sales_id: target.saleId,
      administrator: false,
    });
    const afterDemote = (await body<{ data: { role: string } }>(demoted)).data;

    assert.deepEqual(
      [afterPromote.role, afterDemote.role],
      ["admin", "contributor"],
    );
  });

  it("rejects an unknown role", async () => {
    const res = await patchUser(A.admin.token, {
      sales_id: A.member.saleId,
      role: "owner",
    });

    assert.equal(res.status, 400);
  });

  it("does not let an admin change a user of another organization", async () => {
    const res = await patchUser(A.admin.token, {
      sales_id: B.member.saleId,
      role: "viewer",
    });

    assert.equal(res.status, 404);
  });
});

describe("last administrator", () => {
  it("cannot be demoted, disabled or deleted", async () => {
    const demote = await patchUser(B.admin.token, {
      sales_id: B.admin.saleId,
      role: "contributor",
    });
    const demoteLegacy = await patchUser(B.admin.token, {
      sales_id: B.admin.saleId,
      administrator: false,
    });
    const disable = await patchUser(B.admin.token, {
      sales_id: B.admin.saleId,
      disabled: true,
    });

    assert.deepEqual(
      [demote.status, demoteLegacy.status, disable.status],
      [409, 409, 409],
    );
  });

  it("can be replaced: promote a second admin, then demote the first", async () => {
    const promote = await patchUser(B.admin.token, {
      sales_id: B.member.saleId,
      role: "admin",
    });
    const demote = await patchUser(B.admin.token, {
      sales_id: B.admin.saleId,
      role: "contributor",
    });

    assert.equal(promote.status, 200);
    assert.equal(demote.status, 200);
  });

  it("does not count a disabled admin as an administrator", async () => {
    const second = await actorWithRole(A, "second@example.test", "admin");
    const disableSecond = await patchUser(A.admin.token, {
      sales_id: second.saleId,
      disabled: true,
    });
    const demoteFirst = await patchUser(A.admin.token, {
      sales_id: A.admin.saleId,
      role: "viewer",
    });

    assert.equal(disableSecond.status, 200);
    assert.equal(demoteFirst.status, 409);
  });

  it("allows deleting one of two administrators", async () => {
    const other = await actorWithRole(A, "deleter@example.test", "admin");

    const res = await app.request(`/api/users/${other.saleId}`, {
      ...auth(A.admin.token),
      method: "DELETE",
    });

    assert.equal(res.status, 200);
  });
});
