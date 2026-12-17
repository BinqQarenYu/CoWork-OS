import type { ApprovalRequest } from "../../shared/types";

/**
 * Pure check for computer-use app-grant approvals so App.tsx can classify
 * pending approvals without eagerly importing the dialog component bundle.
 */
export function isComputerUseAppGrantApproval(approval: ApprovalRequest): boolean {
  return (
    approval.type === "computer_use" &&
    Boolean(approval.details) &&
    typeof approval.details === "object" &&
    (approval.details as { kind?: string }).kind === "computer_use_app_grant"
  );
}
