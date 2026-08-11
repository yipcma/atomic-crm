import { lazy, Suspense } from "react";
import { useGetList } from "ra-core";

import { Skeleton } from "@/components/ui/skeleton";
import type { Contact, ContactNote } from "../types";
import { DashboardActivityLog } from "./DashboardActivityLog";
import { DashboardStepper } from "./DashboardStepper";

// The charting library is ~220 kB and this is its only consumer. Loading it
// lazily keeps it out of the initial bundle entirely: the mobile dashboard
// never renders a chart, and even on desktop it is only needed once the
// organization actually has deals.
const DealsChart = lazy(() =>
  import("./DealsChart").then((m) => ({ default: m.DealsChart })),
);
import { HotContacts } from "./HotContacts";
import { MentionsList } from "./MentionsList";
import { TasksList } from "./TasksList";

export const Dashboard = () => {
  const {
    data: dataContact,
    total: totalContact,
    isPending: isPendingContact,
  } = useGetList<Contact>("contacts", {
    pagination: { page: 1, perPage: 1 },
  });

  const { total: totalContactNotes, isPending: isPendingContactNotes } =
    useGetList<ContactNote>("contact_notes", {
      pagination: { page: 1, perPage: 1 },
    });

  const { total: totalDeal, isPending: isPendingDeal } = useGetList<Contact>(
    "deals",
    {
      pagination: { page: 1, perPage: 1 },
    },
  );

  const isPending = isPendingContact || isPendingContactNotes || isPendingDeal;

  if (isPending) {
    return null;
  }

  if (!totalContact) {
    return <DashboardStepper step={1} />;
  }

  if (!totalContactNotes) {
    return <DashboardStepper step={2} contactId={dataContact?.[0]?.id} />;
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-12 gap-6 mt-1">
      <div className="md:col-span-3">
        <div className="flex flex-col gap-4">
          <HotContacts />
        </div>
      </div>
      <div className="md:col-span-6">
        <div className="flex flex-col gap-6">
          {totalDeal ? (
            <Suspense fallback={<Skeleton className="h-64 w-full" />}>
              <DealsChart />
            </Suspense>
          ) : null}
          <MentionsList />
          <DashboardActivityLog />
        </div>
      </div>

      <div className="md:col-span-3">
        <TasksList />
      </div>
    </div>
  );
};
