import { lazy } from "react";
import type { Sale } from "../types";
import { SalesList } from "./SalesList";

// Team management is admin-only, so both forms stay out of the entry chunk.
const SalesCreate = lazy(() =>
  import("./SalesCreate").then((m) => ({ default: m.SalesCreate })),
);
const SalesEdit = lazy(() =>
  import("./SalesEdit").then((m) => ({ default: m.SalesEdit })),
);

export default {
  list: SalesList,
  create: SalesCreate,
  edit: SalesEdit,
  recordRepresentation: (record: Sale) =>
    `${record.first_name} ${record.last_name}`,
};
