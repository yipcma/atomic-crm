import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { app, initialize } from "../index.js";
import { env } from "../env.js";
import { closeDb, resetDb } from "../test/db.js";
import { post } from "../test/fixtures.js";

before(async () => {
  await resetDb();
  await initialize();
});

afterEach(() => {
  env.allowSelfSignup = true;
});

after(async () => {
  await closeDb();
});

const signupBody = (email: string) => ({
  email,
  password: "correct horse battery staple",
  first_name: "Ada",
  last_name: "Admin",
  organization_name: "Acme",
});

describe("self-service sign-up", () => {
  it("creates an organization while sign-up is allowed", async () => {
    const res = await app.request(
      "/api/auth/signup",
      post("", signupBody("open@example.test")),
    );

    assert.equal(res.status, 201);
  });

  it("refuses to create an organization once sign-up is turned off", async () => {
    env.allowSelfSignup = false;

    const res = await app.request(
      "/api/auth/signup",
      post("", signupBody("closed@example.test")),
    );

    assert.equal(res.status, 403);
  });

  it("tells the login page whether to offer the sign-up link", async () => {
    env.allowSelfSignup = false;

    const res = await app.request("/api/init-state");

    assert.equal(
      ((await res.json()) as { allow_signup: boolean }).allow_signup,
      false,
    );
  });
});
