import { lazy } from "react";
import type { Contact } from "../types";
import { ContactList } from "./ContactList";
import { ContactShow } from "./ContactShow";

// The create and edit forms are only reached from a deliberate action, so they
// load on demand rather than riding along in the entry chunk.
const ContactCreate = lazy(() =>
  import("./ContactCreate").then((m) => ({ default: m.ContactCreate })),
);
const ContactEdit = lazy(() =>
  import("./ContactEdit").then((m) => ({ default: m.ContactEdit })),
);

export default {
  list: ContactList,
  show: ContactShow,
  edit: ContactEdit,
  create: ContactCreate,
  recordRepresentation: (record: Contact) =>
    record?.first_name + " " + record?.last_name,
};
