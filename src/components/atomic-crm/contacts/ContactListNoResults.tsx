import { useListContext, useTranslate } from "ra-core";
import { Button } from "@/components/ui/button";

/**
 * Shown when the contacts query succeeded but matched nothing.
 *
 * The desktop list previously rendered an empty container here, and the mobile
 * list said "No contacts found" -- neither of which mentions that a filter is
 * doing the hiding. A contact that merely fell out of an active filter then
 * looks deleted: completing a contact's last task drops it out of the "with
 * pending tasks" filter, and since that filter is persisted in the store it is
 * often left on from a previous session. Saying which case this is, and
 * offering to clear the filters, is the difference between "hidden" and "gone".
 */
export const ContactListNoResults = () => {
  const translate = useTranslate();
  const { filterValues, setFilters } = useListContext();
  const hasFilters = Object.keys(filterValues ?? {}).length > 0;

  return (
    <div className="flex flex-col items-center justify-center gap-3 p-8 text-center">
      <p className="text-muted-foreground text-sm">
        {hasFilters
          ? translate("resources.contacts.list.filtered_empty")
          : translate("resources.contacts.empty.title")}
      </p>
      {hasFilters && (
        <Button variant="outline" size="sm" onClick={() => setFilters({})}>
          {translate("ra.navigation.clear_filters")}
        </Button>
      )}
    </div>
  );
};
