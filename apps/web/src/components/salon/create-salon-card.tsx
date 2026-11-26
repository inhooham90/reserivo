"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { createSalonSchema, type BusinessAddress, type CreateSalonInput, type MySalon } from "@reserivo/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import type { z } from "zod";
import { FieldError } from "@/components/field-error";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, ApiError } from "@/lib/api";

/**
 * Used in two places: the first-run screen for someone with no salon yet, and
 * Settings → Your salons for anyone opening another.
 */
export function CreateSalonCard({
  title,
  description,
  onCancel,
  prefill,
}: {
  title?: string;
  description?: string;
  onCancel?: () => void;
  /** From an approved business request: the name to start from, and contact details saved with the business. */
  prefill?: { name: string; phone: string; address: BusinessAddress };
}) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const t = useTranslations("settings.createSalon");
  const common = useTranslations("common");
  const [serverError, setServerError] = useState<string | null>(null);
  const timezones = useMemo(() => Intl.supportedValuesOf("timeZone"), []);
  const browserZone = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, []);

  // takesAppointments has a schema default, so the input type is looser than the output.
  const form = useForm<z.input<typeof createSalonSchema>, unknown, CreateSalonInput>({
    resolver: zodResolver(createSalonSchema),
    defaultValues: {
      name: prefill?.name ?? "",
      slug: prefill ? slugify(prefill.name) : "",
      timezone: browserZone,
      takesAppointments: true,
      phone: prefill?.phone,
      address: prefill?.address,
    },
  });

  const create = useMutation({
    mutationFn: (input: CreateSalonInput) => api<MySalon>("/salons", { method: "POST", json: input }),
    onSuccess: (salon) => {
      void queryClient.invalidateQueries({ queryKey: ["salons", "mine"] });
      router.push(`/s/${salon.id}/calendar`);
    },
    onError: (err) => setServerError(err instanceof ApiError ? err.message : common("somethingWrong")),
  });

  // Suggest a link from the name until the user edits the link themselves.
  const slugTouched = form.formState.dirtyFields.slug;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title ?? t("title")}</CardTitle>
        <CardDescription>{description ?? t("description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <form method="post"
          onSubmit={form.handleSubmit((v) => {
            setServerError(null);
            create.mutate(v);
          })}
          className="grid max-w-md gap-4"
          noValidate
        >
          <div className="grid gap-1.5">
            <Label htmlFor="salon-name">{t("name")}</Label>
            <Input
              id="salon-name"
              {...form.register("name", {
                onChange: (e) => {
                  if (!slugTouched) form.setValue("slug", slugify(e.target.value), { shouldValidate: false });
                },
              })}
            />
            <FieldError message={form.formState.errors.name?.message} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="salon-slug">{t("url")}</Label>
            <div className="flex items-center gap-1 text-sm text-muted-foreground">
              <span>/</span>
              <Input id="salon-slug" {...form.register("slug")} />
            </div>
            <FieldError message={form.formState.errors.slug?.message} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="salon-tz">{t("timezone")}</Label>
            <select id="salon-tz" className="h-9 rounded-md border border-input bg-transparent px-3 text-sm" {...form.register("timezone")}>
              {timezones.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
            <FieldError message={form.formState.errors.timezone?.message} />
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5" {...form.register("takesAppointments")} />
            <span>
              {t("takesAppointments")}
              <span className="block text-xs text-muted-foreground">{t("takesHint")}</span>
            </span>
          </label>
          {prefill && (
            <p className="text-sm text-muted-foreground">{t("contactFromRequest", { phone: prefill.phone })}</p>
          )}
          <FieldError message={serverError ?? undefined} />
          <div className="flex gap-2">
            <Button type="submit" disabled={create.isPending}>
              {create.isPending ? t("creating") : t("create")}
            </Button>
            {onCancel && (
              <Button type="button" variant="ghost" onClick={onCancel}>
                {common("cancel")}
              </Button>
            )}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function slugify(s: string) {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/[\s-]+/g, "-")
    .slice(0, 50);
}
