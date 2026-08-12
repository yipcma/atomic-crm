import { lazy } from "react";
import { CompanyList } from "./CompanyList";
import { CompanyShow } from "./CompanyShow";

const CompanyCreate = lazy(() =>
  import("./CompanyCreate").then((m) => ({ default: m.CompanyCreate })),
);
const CompanyEdit = lazy(() =>
  import("./CompanyEdit").then((m) => ({ default: m.CompanyEdit })),
);

export default {
  list: CompanyList,
  create: CompanyCreate,
  edit: CompanyEdit,
  show: CompanyShow,
};
