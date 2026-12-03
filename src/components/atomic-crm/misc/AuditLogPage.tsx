import { useCallback, useEffect, useState } from "react";
import { useGetIdentity, useNotify, useTranslate } from "ra-core";
import { Navigate } from "react-router";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiJson } from "@/components/atomic-crm/providers/railway/httpClient";
import type { Identity } from "@/components/atomic-crm/providers/railway/authProvider";

interface AuditEntry {
  id: number;
  actor_sale_id: number | null;
  action: string;
  resource: string | null;
  record_id: string | null;
  created_at: string;
}

const PAGE_SIZE = 50;

/** Admin-only change history for the organization, newest first. */
export const AuditLogPage = () => {
  const { identity, isPending } = useGetIdentity();
  const translate = useTranslate();
  const notify = useNotify();
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);

  const isAdmin = (identity as Identity | undefined)?.administrator === true;

  const load = useCallback(
    async (before?: number) => {
      setLoading(true);
      try {
        const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
        if (before) params.set("before", String(before));
        const { json } = await apiJson<{ data: AuditEntry[] }>(
          `/api/audit_log?${params.toString()}`,
        );
        setEntries((current) =>
          before ? [...current, ...json.data] : json.data,
        );
        setHasMore(json.data.length === PAGE_SIZE);
      } catch (error: any) {
        notify(error?.message ?? "ra.notification.http_error", {
          type: "error",
        });
      } finally {
        setLoading(false);
      }
    },
    [notify],
  );

  useEffect(() => {
    if (isAdmin) void load();
  }, [isAdmin, load]);

  if (isPending) return null;
  if (!isAdmin) return <Navigate to="/" replace />;

  return (
    <div className="mx-auto mt-4 w-full max-w-4xl space-y-4">
      <h1 className="text-2xl font-semibold">
        {translate("crm.audit_log.title", { _: "Activity history" })}
      </h1>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>
              {translate("crm.audit_log.when", { _: "When" })}
            </TableHead>
            <TableHead>
              {translate("crm.audit_log.action", { _: "Action" })}
            </TableHead>
            <TableHead>
              {translate("crm.audit_log.record", { _: "Record" })}
            </TableHead>
            <TableHead>
              {translate("crm.audit_log.actor", { _: "By (user id)" })}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {entries.map((entry) => (
            <TableRow key={entry.id}>
              <TableCell>
                {new Date(entry.created_at).toLocaleString()}
              </TableCell>
              <TableCell>{entry.action}</TableCell>
              <TableCell>
                {[entry.resource, entry.record_id].filter(Boolean).join(" #")}
              </TableCell>
              <TableCell>{entry.actor_sale_id ?? ""}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {hasMore ? (
        <Button
          variant="outline"
          disabled={loading}
          onClick={() => void load(entries[entries.length - 1]?.id)}
        >
          {translate("crm.audit_log.more", { _: "Load more" })}
        </Button>
      ) : null}
    </div>
  );
};

AuditLogPage.path = "/audit-log";
