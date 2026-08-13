import { I18nContextProvider, ListContextProvider } from "ra-core";
import { render } from "vitest-browser-react";

import { ContactListNoResults } from "./ContactListNoResults";
import { testI18nProvider } from "../providers/commons/i18nProvider";

const renderWithFilters = async (
  filterValues: Record<string, unknown>,
  setFilters = vi.fn(),
) => {
  const screen = await render(
    <I18nContextProvider value={testI18nProvider}>
      <ListContextProvider
        value={
          {
            filterValues,
            setFilters,
            data: [],
            total: 0,
            isPending: false,
          } as any
        }
      >
        <ContactListNoResults />
      </ListContextProvider>
    </I18nContextProvider>,
  );
  return { screen, setFilters };
};

describe("ContactListNoResults", () => {
  // The reported bug: completing a contact's last task drops it out of the
  // "with pending tasks" filter, and the list then rendered nothing at all --
  // so the contact looked deleted rather than hidden.
  it("says a filter is hiding the contacts when one is active", async () => {
    const { screen } = await renderWithFilters({ "nb_tasks@gt": 0 });

    await expect
      .element(screen.getByText("No contacts match the current filters."))
      .toBeVisible();
  });

  it("offers a way to clear the filters that are hiding them", async () => {
    const { screen, setFilters } = await renderWithFilters({
      "nb_tasks@gt": 0,
    });

    await screen.getByRole("button", { name: /clear/i }).click();

    expect(setFilters).toHaveBeenCalledWith({});
  });

  it("does not blame filters when the list is genuinely empty", async () => {
    const { screen } = await renderWithFilters({});

    await expect.element(screen.getByText("No contacts found")).toBeVisible();
    expect(
      screen.container.textContent?.includes("match the current filters"),
    ).toBe(false);
    expect(screen.container.querySelector("button")).toBeNull();
  });

  // A falsy filter value still means the filter is on -- `nb_tasks@gt: 0` is
  // exactly the filter behind this bug, so a truthiness check here would put
  // the list right back to explaining nothing.
  it("treats a falsy filter value as an active filter", async () => {
    const { screen } = await renderWithFilters({ "nb_tasks@gt": 0 });

    await expect
      .element(screen.getByRole("button", { name: /clear/i }))
      .toBeVisible();
  });
});
