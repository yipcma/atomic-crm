import { afterEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { env } from "./env.js";
import { enrichCompanyLogo, enrichContactAvatar } from "./behaviors.js";

afterEach(() => {
  env.enrichAvatars = false;
  mock.restoreAll();
});

describe("avatar enrichment", () => {
  it("is off by default, so no email hash leaves the server", () => {
    assert.equal(env.enrichAvatars, false);
  });

  it("makes no outbound request while disabled", async () => {
    const fetchMock = mock.method(globalThis, "fetch", async () => {
      throw new Error("unexpected outbound request");
    });
    const contact: Record<string, unknown> = {
      email_jsonb: [{ email: "ada@example.test", type: "Work" }],
    };
    const company: Record<string, unknown> = { website: "https://acme.test" };

    await enrichContactAvatar(contact);
    await enrichCompanyLogo(company);

    assert.equal(fetchMock.mock.callCount(), 0);
    assert.equal(contact.avatar, undefined);
    assert.equal(company.logo, undefined);
  });
});
