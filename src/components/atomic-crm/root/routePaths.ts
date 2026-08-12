/**
 * Paths for the pages that are loaded lazily.
 *
 * These live apart from the page components because `<Route path={X.path}>`
 * and every `<Link to={X.path}>` read a static off the component -- which
 * means importing the component just to learn its path, defeating the lazy
 * load. Each page still assigns its own `X.path` from here, so the value has
 * one source and anything already reading `X.path` keeps working.
 *
 * Eagerly-loaded pages (the pre-authentication login flow) are deliberately
 * absent: they have no reason to be listed twice.
 */
export const ROUTES = {
  profile: "/profile",
  settings: "/settings",
  import: "/import",
  changelog: "/changelog",
  superAdminOrganizations: "/admin/organizations",
} as const;
