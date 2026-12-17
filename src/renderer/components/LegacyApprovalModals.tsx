import type { ApprovalRequest, ApprovalResponseAction } from "../../shared/types";
import { ApproveAllSessionWarningDialog } from "./ApproveAllSessionWarningDialog";
import { BrowserUseApprovalDialog, isBrowserUseDomainApproval } from "./BrowserUseApprovalDialog";
import { ComputerUseApprovalDialog } from "./ComputerUseApprovalDialog";
import { GenericApprovalDialog } from "./GenericApprovalDialog";

export interface LegacyApprovalModalsProps {
  approveAllSessionWarningOpen: boolean;
  computerUseAppGrantApproval: ApprovalRequest | null;
  genericApproval: ApprovalRequest | null;
  dockedBrowserApprovalId: string | null;
  onConfirmApproveAll: () => void;
  onCancelApproveAll: () => void;
  onRespondApproval: (
    approval: ApprovalRequest,
    approved: boolean,
    action?: ApprovalResponseAction,
    expectedRevisionHash?: string,
  ) => void;
  onShowApproveAllWarning: () => void;
}

/**
 * Lazily loaded container for legacy modal approval dialogs.
 * Kept out of App.tsx's initial bundle so normal chat never parses or mounts
 * these 4 modal trees unless a legacy modal approval is actually active.
 */
export function LegacyApprovalModals({
  approveAllSessionWarningOpen,
  computerUseAppGrantApproval,
  genericApproval,
  dockedBrowserApprovalId,
  onConfirmApproveAll,
  onCancelApproveAll,
  onRespondApproval,
  onShowApproveAllWarning,
}: LegacyApprovalModalsProps) {
  if (approveAllSessionWarningOpen) {
    return (
      <ApproveAllSessionWarningDialog
        onConfirm={onConfirmApproveAll}
        onCancel={onCancelApproveAll}
      />
    );
  }

  if (computerUseAppGrantApproval) {
    return (
      <ComputerUseApprovalDialog
        approval={computerUseAppGrantApproval}
        onAllowSession={() => onRespondApproval(computerUseAppGrantApproval, true)}
        onDeny={() => onRespondApproval(computerUseAppGrantApproval, false)}
      />
    );
  }

  if (!genericApproval || genericApproval.id === dockedBrowserApprovalId) {
    return null;
  }

  if (isBrowserUseDomainApproval(genericApproval)) {
    return (
      <BrowserUseApprovalDialog
        approval={genericApproval}
        onRespond={(action) =>
          onRespondApproval(genericApproval, action.startsWith("allow_"), action)
        }
      />
    );
  }

  return (
    <GenericApprovalDialog
      approval={genericApproval}
      onRespond={(action, expectedRevisionHash) =>
        onRespondApproval(
          genericApproval,
          action.startsWith("allow_"),
          action,
          expectedRevisionHash,
        )
      }
      onApproveAllSession={onShowApproveAllWarning}
    />
  );
}
