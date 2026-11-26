import type { BusinessRequestStatus } from "@reserivo/shared";

/** Business requests by status. Shared by the Requests page and the console header's pending count. */
export const adminRequestsKey = (status: BusinessRequestStatus) => ["admin", "business-requests", status] as const;
