import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { app } from "../index.js";
import { closeDb, pool } from "../test/db.js";
import { auth, post, seedTwoOrgs, type OrgFixture } from "../test/fixtures.js";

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

async function createUser(email: string) {
  const res = await app.request(
    "/api/users",
    post(A.admin.token, {
      email,
      first_name: "New",
      last_name: "Person",
    }),
  );
  assert.equal(res.status, 201);
  return json<{ data: { id: number }; invite_token: string }>(res);
}

const setPassword = (token: string, password: string) =>
  app.request("/api/auth/set-password", post("", { token, password }));

const login = (email: string, password: string) =>
  app.request("/api/auth/login", post("", { email, password }));

describe("single-use password links", () => {
  it("accepts an invite link once and refuses it afterwards", async () => {
    const { invite_token } = await createUser("once@example.test");

    const first = await setPassword(invite_token, PASSWORD);
    const second = await setPassword(invite_token, "another long passphrase");

    assert.equal(first.status, 200);
    assert.equal(second.status, 401);
    assert.equal((await login("once@example.test", PASSWORD)).status, 200);
  });

  it("retires every earlier reset link once one of them is used", async () => {
    const { data, invite_token: first } =
      await createUser("links@example.test");
    await setPassword(first, PASSWORD);
    const reset = async () => {
      const res = await app.request("/api/update_password", {
        ...auth(A.admin.token),
        method: "PATCH",
        body: JSON.stringify({ sales_id: data.id }),
      });
      return (await json<{ invite_token: string }>(res)).invite_token;
    };
    const one = await reset();
    const two = await reset();

    const useOne = await setPassword(one, "brand new passphrase one");
    const useTwo = await setPassword(two, "brand new passphrase two");

    assert.equal(useOne.status, 200);
    assert.equal(useTwo.status, 401);
  });
});

describe("password change", () => {
  it("signs out sessions that were issued before it", async () => {
    const { data, invite_token } = await createUser("session@example.test");
    await setPassword(invite_token, PASSWORD);
    const before = await json<{ access_token: string; refresh_token: string }>(
      await login("session@example.test", PASSWORD),
    );
    const stillIn = await app.request(
      "/api/auth/identity",
      auth(before.access_token),
    );
    assert.equal(stillIn.status, 200);

    const reset = await app.request("/api/update_password", {
      ...auth(A.admin.token),
      method: "PATCH",
      body: JSON.stringify({ sales_id: data.id }),
    });
    const { invite_token: resetToken } = await json<{ invite_token: string }>(
      reset,
    );
    await setPassword(resetToken, "a different long passphrase");

    const oldAccess = await app.request(
      "/api/auth/identity",
      auth(before.access_token),
    );
    const oldRefresh = await app.request(
      "/api/auth/refresh",
      post("", { refresh_token: before.refresh_token }),
    );
    const newLogin = await login(
      "session@example.test",
      "a different long passphrase",
    );
    assert.equal(oldAccess.status, 401);
    assert.equal(oldRefresh.status, 401);
    assert.equal(newLogin.status, 200);
  });
});

describe("token refresh", () => {
  it("refuses to refresh for a disabled organization", async () => {
    const { refresh_token } = await json<{ refresh_token: string }>(
      await login(A.admin.email, PASSWORD),
    );
    await pool.query(
      "update public.organizations set disabled = true where id = $1",
      [A.orgId],
    );

    const res = await app.request(
      "/api/auth/refresh",
      post("", { refresh_token }),
    );
    await pool.query(
      "update public.organizations set disabled = false where id = $1",
      [A.orgId],
    );

    assert.equal(res.status, 403);
  });
});
