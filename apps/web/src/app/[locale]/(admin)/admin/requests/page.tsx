"use client";

import type { AdminBusinessRequest, BusinessRequestStatus } from "@reserivo/shared";
import { formatAddress, mapsHref, telHref } from "@reserivo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { FieldError } from "@/components/field-error";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Link } from "@/i18n/navigation";
import { adminRequestsKey } from "@/lib/admin-queries";
import { api } from "@/lib/api";
import { useFormat } from "@/lib/use-format";


const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * Accounts asking to become business accounts. Approving here is the same
 * approval as the button on a person's page, plus an email telling them; the
 * business itself is still created by them, from the details they sent.
 */
export default function AdminRequestsPage() {
  const t = useTranslations("admin.requests");
  const common = useTranslations("common");
  const [status, setStatus] = useState<BusinessRequestStatus>("PENDING");
  const requests = useQuery({
    queryKey: adminRequestsKey(status),
    queryFn: () => api<AdminBusinessRequest[]>(`/admin/business-requests?status=${status}`),
  });

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div>
          <CardTitle role="heading" aria-level={1}>
            {t("title")}
          </CardTitle>
          <CardDescription>{t(`hint.${status}`)}</CardDescription>
        </div>
        <select
          aria-label={t("filterLabel")}
          className="h-8 rounded-md border border-input bg-card px-2 text-sm"
          value={status}
          onChange={(e) => setStatus(e.target.value as BusinessRequestStatus)}
        >
          <option value="PENDING">{t("filter.PENDING")}</option>
          <option value="APPROVED">{t("filter.APPROVED")}</option>
          <option value="DECLINED">{t("filter.DECLINED")}</option>
        </select>
      </CardHeader>
      <CardContent>
        {requests.isPending && <p className="text-sm text-muted-foreground">{common("loading")}</p>}
        <FieldError message={requests.error?.message} />
        {requests.data?.length === 0 && <p className="text-sm text-muted-foreground">{t(`empty.${status}`)}</p>}
        <ul className="divide-y">
          {requests.data?.map((r) => <RequestRow key={r.id} request={r} />)}
        </ul>
      </CardContent>
    </Card>
  );
}

function RequestRow({ request: r }: { request: AdminBusinessRequest }) {
  const t = useTranslations("admin.requests");
  const f = useFormat();
  const queryClient = useQueryClient();
  const date = (iso: string) => f.inTz(iso, browserZone(), "dateTimeShort");

  const decide = useMutation({
    mutationFn: (action: "approve" | "decline") =>
      api(`/admin/business-requests/${r.id}/${action}`, { method: "POST" }),
    // Refetch every status list and the user pages: the row moves lists and the account's flag changes.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["admin"] }),
  });

  return (
    <li data-component="AdminBusinessRequest" className="grid gap-4 py-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] md:items-start">
      <div className="grid gap-1 text-sm">
        <p className="text-base font-medium">{r.businessName}</p>
        <a href={mapsHref(formatAddress(r.address) ?? "")} target="_blank" rel="noopener noreferrer" className="underline-offset-4 hover:underline">
          {formatAddress(r.address)}
        </a>
        <a href={telHref(r.phone)} className="underline-offset-4 hover:underline">
          {r.phone}
        </a>
        <p className="text-xs text-muted-foreground">{t("submitted", { date: date(r.createdAt) })}</p>
      </div>

      <div className="grid gap-1 text-sm">
        <Link href={`/admin/users/${r.user.id}`} className="font-medium underline-offset-4 hover:underline">
          {r.user.name}
        </Link>
        <span className="flex flex-wrap items-center gap-2 text-muted-foreground">
          {r.user.email}
          {r.user.emailVerified ? (
            <Badge variant="secondary">{t("emailConfirmed")}</Badge>
          ) : (
            <Badge variant="outline">{t("emailUnconfirmed")}</Badge>
          )}
        </span>
        <span className="text-xs text-muted-foreground">{t("accountSince", { date: date(r.user.createdAt) })}</span>
      </div>

      <div className="grid justify-items-start gap-2 md:justify-items-end">
        {r.status === "PENDING" ? (
          <div className="flex gap-2">
            <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate("approve")}>
              {t("approve")}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={decide.isPending}
              onClick={() => {
                if (confirm(t("declineConfirm", { name: r.businessName }))) decide.mutate("decline");
              }}
            >
              {t("decline")}
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {t(`decided.${r.status}`, { name: r.decidedByName ?? "—", date: r.decidedAt ? date(r.decidedAt) : "" })}
          </p>
        )}
        <FieldError message={decide.error?.message} />
      </div>
    </li>
  );
}
