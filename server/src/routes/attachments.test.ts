import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { app } from "../index.js";
import { closeDb } from "../test/db.js";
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

async function upload(token: string) {
  const form = new FormData();
  form.set("file", new File(["hello"], "n.txt", { type: "text/plain" }));
  const res = await app.request("/storage/upload", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  assert.equal(res.status, 201);
  return (await res.json()) as { path: string; src: string };
}

const bare = (src: string) => src.split("?")[0];

describe("attachment access", () => {
  it("refuses an unsigned, unauthenticated read", async () => {
    const file = await upload(A.admin.token);

    const res = await app.request(bare(file.src));

    assert.equal(res.status, 401);
  });

  it("serves a signed link without a session", async () => {
    const file = await upload(A.admin.token);

    const res = await app.request(file.src);

    assert.equal(res.status, 200);
    assert.equal(await res.text(), "hello");
  });

  it("rejects a tampered signature", async () => {
    const file = await upload(A.admin.token);

    const res = await app.request(`${file.src}0`);

    assert.equal(res.status, 401);
  });

  it("serves the owning organization's session but hides the file from another tenant", async () => {
    const file = await upload(A.admin.token);

    const own = await app.request(bare(file.src), auth(A.member.token));
    const other = await app.request(bare(file.src), auth(B.admin.token));

    assert.equal(own.status, 200);
    assert.equal(other.status, 404);
  });
});

describe("attachment references in records", () => {
  it("returns signed links for a note's attachment and stores the bare path", async () => {
    const file = await upload(A.admin.token);
    const attachments = [{ src: bare(file.src), path: file.path, title: "n" }];

    const res = await app.request(
      `/api/contact_notes/${A.contactNote}`,
      put(A.admin.token, { attachments }),
    );
    const note = (await res.json()) as { attachments: { src: string }[] };

    assert.match(note.attachments[0].src, /\?exp=\d+&sig=/);
    const fetched = await app.request(note.attachments[0].src);
    assert.equal(fetched.status, 200);
  });

  it("does not persist a signature a client round-trips", async () => {
    const file = await upload(A.admin.token);

    await app.request(
      `/api/contact_notes/${A.contactNote}`,
      put(A.admin.token, {
        attachments: [{ src: file.src, path: file.path, title: "n" }],
      }),
    );
    const { rows } = await (
      await import("../db.js")
    ).query<{ src: string }>(
      "select a ->> 'src' as src from public.contact_notes, unnest(attachments) a where id = $1",
      [A.contactNote],
    );

    assert.equal(rows[0].src, bare(file.src));
  });

  it("rejects a note that points at another tenant's file", async () => {
    const foreign = await upload(B.admin.token);

    const res = await app.request(
      `/api/contact_notes/${A.contactNote}`,
      put(A.admin.token, {
        attachments: [
          { src: bare(foreign.src), path: foreign.path, title: "x" },
        ],
      }),
    );

    assert.equal(res.status, 400);
  });

  it("does not delete another tenant's file through a forged path", async () => {
    const foreign = await upload(B.admin.token);
    const mine = await upload(A.admin.token);
    const create = await app.request(
      "/api/contact_notes",
      post(A.admin.token, {
        contact_id: A.contact,
        text: "t",
        date: new Date().toISOString(),
        sales_id: A.admin.saleId,
        attachments: [{ src: bare(mine.src), path: mine.path, title: "m" }],
      }),
    );
    const note = (await create.json()) as { id: number };

    await app.request(
      `/api/contact_notes/${note.id}`,
      put(A.admin.token, { attachments: [] }),
    );

    const stillThere = await app.request(foreign.src);
    assert.equal(stillThere.status, 200);
    const mineGone = await app.request(mine.src);
    assert.equal(mineGone.status, 404);
  });
});
