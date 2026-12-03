import "hono";
import type { Role } from "./permissions.js";

export interface CurrentSale {
  id: number;
  administrator: boolean;
  role: Role;
  disabled: boolean;
  organization_id: number;
  email: string;
  superAdmin: boolean;
  pillars: string[];
}

declare module "hono" {
  interface ContextVariableMap {
    userId: string;
    sale: CurrentSale;
  }
}
