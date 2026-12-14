"use client";

import type { AcceptInvitationResponse, InvitationPreview } from "@reserivo/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@/i18n/navigation";
import { useParams } from "next/navigation";
import { FieldError } from "@/components/field-error";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { api, ApiError } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useFormat } from "@/lib/use-format";

/** Landing for an invite link. Public to read; accepting needs a session with the invited email. */
export default function InvitePage() {
  const f = useFormat();
  const { token } = useParams<{ token: string }>();
  const { status, user } = useAuth();
  const router = useRouter();
  const next = encodeURIComponent(`/invite/${token}`);

  const preview = useQuery({
    queryKey: ["invite", token],
    queryFn: () => api<InvitationPreview>(`/invitations/${token}`),
    retry: false,
  });

  const accept = useMutation({
    mutationFn: () => api<AcceptInvitationResponse>(`/invitations/${token}/accept`, { method: "POST" }),
    onSuccess: (r) => router.replace(`/s/${r.salonId}`),
  });

  return (
    <main id="main" tabIndex={-1} className="flex flex-1 items-center justify-center p-6 outline-none">
      {/* Not translated yet: English on every locale, so it says so (WCAG 3.1.2). */}
      <Card lang="en" className="w-full max-w-md">
        {preview.isPending && <CardContent className="text-muted-foreground">Loading…</CardContent>}
        {preview.isError && (
          <CardHeader>
            <CardTitle role="heading" aria-level={1}>This invite is not available</CardTitle>
            <CardDescription>
              {preview.error instanceof ApiError ? preview.error.message : "The link may be wrong, used, or expired."}
            </CardDescription>
          </CardHeader>
        )}
        {preview.data && (
          <>
            <CardHeader>
              <CardTitle role="heading" aria-level={1}>Join {preview.data.salonName}</CardTitle>
              <CardDescription>
                You have been invited as {f.roles(preview.data.roles)}. This invite is for{" "}
                <span className="font-medium text-foreground">{preview.data.email}</span>.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
              {status === "loading" && <p className="text-sm text-muted-foreground">Checking your session…</p>}
              {status === "anonymous" && (
                <div className="flex gap-2">
                  <Button nativeButton={false} render={<Link href={`/login?next=${next}`} />}>
                    Sign in to accept
                  </Button>
                  <Button variant="outline" nativeButton={false} render={<Link href={`/register?next=${next}`} />}>
                    Create account
                  </Button>
                </div>
              )}
              {status === "authenticated" && user && (
                <>
                  {user.email !== preview.data.email && (
                    <p className="text-sm text-muted-foreground">
                      You are signed in as {user.email}. Sign in with the invited email to accept.
                    </p>
                  )}
                  <FieldError message={accept.error instanceof ApiError ? accept.error.message : undefined} />
                  <Button onClick={() => accept.mutate()} disabled={accept.isPending || user.email !== preview.data.email}>
                    {accept.isPending ? "Joining…" : `Join as ${user.name}`}
                  </Button>
                </>
              )}
            </CardContent>
          </>
        )}
      </Card>
    </main>
  );
}
