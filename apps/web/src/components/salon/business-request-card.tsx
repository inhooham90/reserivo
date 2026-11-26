"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { createBusinessRequestSchema, formatAddress, type BusinessRequest, type CreateBusinessRequestInput } from "@reserivo/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Controller, useForm } from "react-hook-form";
import type { z } from "zod";
import { AddressFields, emptyAddress, type AddressDraft } from "@/components/address-fields";
import { FieldError } from "@/components/field-error";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, ApiError } from "@/lib/api";
import { useFormat } from "@/lib/use-format";

export const businessRequestKey = ["me", "business-request"] as const;

/** The account's latest request, or null if it never asked. */
export function useBusinessRequest(enabled = true) {
  return useQuery({
    queryKey: businessRequestKey,
    queryFn: async () => (await api<{ request: BusinessRequest | null }>("/me/business-request")).request,
    enabled,
  });
}

const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * Asking Morrri to make this a business account: name, address and phone,
 * reviewed by a site admin. Shown in place of the create form to accounts
 * that are not approved yet. While a request waits it says so; after a
 * decline the form comes back so they can ask again.
 */
export function BusinessRequestCard({ heading = true }: { heading?: boolean }) {
  const t = useTranslations("settings.businessRequest");
  const common = useTranslations("common");
  const f = useFormat();
  const queryClient = useQueryClient();
  const request = useBusinessRequest();

  const form = useForm<z.input<typeof createBusinessRequestSchema>, unknown, CreateBusinessRequestInput>({
    resolver: zodResolver(createBusinessRequestSchema),
    // The state starts as "" for the "Choose a state" option; the schema turns that into an error, not a value.
    defaultValues: { businessName: "", address: { ...emptyAddress } as z.input<typeof createBusinessRequestSchema>["address"], phone: "" },
  });
  const submit = useMutation({
    mutationFn: (input: CreateBusinessRequestInput) => api<BusinessRequest>("/me/business-request", { method: "POST", json: input }),
    onSuccess: (saved) => queryClient.setQueryData(businessRequestKey, saved),
  });

  if (request.isPending) return <p className="text-muted-foreground">{common("loading")}</p>;
  const latest = request.data;

  if (latest?.status === "PENDING") {
    return (
      <Card data-component="BusinessRequestCard">
        <CardHeader>
          <CardTitle role={heading ? "heading" : undefined} aria-level={heading ? 1 : undefined}>
            {t("pendingTitle")}
          </CardTitle>
          <CardDescription>{t("pendingBody", { date: f.inTz(latest.createdAt, browserZone(), "dateWithYear") })}</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-1 text-sm">
            <Row label={t("businessName")}>{latest.businessName}</Row>
            <Row label={t("address")}>{formatAddress(latest.address)}</Row>
            <Row label={t("phone")}>{latest.phone}</Row>
          </dl>
        </CardContent>
      </Card>
    );
  }

  const fieldError = (name: "businessName" | "phone") => form.formState.errors[name]?.message;
  const addressErrors = form.formState.errors.address;
  const serverError = submit.error ? (submit.error instanceof ApiError ? submit.error.message : common("somethingWrong")) : undefined;

  return (
    <Card data-component="BusinessRequestCard">
      <CardHeader>
        <CardTitle role={heading ? "heading" : undefined} aria-level={heading ? 1 : undefined}>
          {t("title")}
        </CardTitle>
        <CardDescription>{latest?.status === "DECLINED" ? t("declinedBody") : t("body")}</CardDescription>
      </CardHeader>
      <CardContent>
        <form method="post" noValidate className="grid max-w-md gap-4" onSubmit={form.handleSubmit((v) => submit.mutate(v))}>
          <div className="grid gap-1.5">
            <Label htmlFor="request-name">{t("businessName")}</Label>
            <Input id="request-name" autoComplete="organization" aria-invalid={!!fieldError("businessName")} {...form.register("businessName")} />
            <FieldError message={fieldError("businessName")} />
          </div>
          <fieldset className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">{t("address")}</legend>
            <Controller
              control={form.control}
              name="address"
              render={({ field }) => (
                <AddressFields
                  idPrefix="request-address"
                  value={field.value as AddressDraft}
                  onChange={field.onChange}
                  errors={{
                    line: addressErrors?.line?.message,
                    city: addressErrors?.city?.message,
                    state: addressErrors?.state?.message,
                    zip: addressErrors?.zip?.message,
                  }}
                />
              )}
            />
          </fieldset>
          <div className="grid gap-1.5">
            <Label htmlFor="request-phone">{t("phone")}</Label>
            <Input id="request-phone" type="tel" autoComplete="tel" aria-invalid={!!fieldError("phone")} {...form.register("phone")} />
            <FieldError message={fieldError("phone")} />
          </div>
          <p className="text-sm text-muted-foreground">{t("whatNext")}</p>
          <FieldError message={serverError} />
          <Button type="submit" className="justify-self-start" disabled={submit.isPending}>
            {submit.isPending ? t("sending") : t("send")}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[8rem_minmax(0,1fr)] gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
