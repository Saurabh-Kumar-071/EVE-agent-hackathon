import type { UserRole } from "@/db/models";

export interface SessionUser {
  userId: string;
  companyId: string;
  role: UserRole;
  name: string;
  email: string;
}

export interface ShipmentRow {
  _id: string;
  shipmentCode: string;
  dealerName: string;
  originCity?: string;
  originState?: string;
  destinationCity: string;
  destinationState: string;
  cargoDescription: string;
  itemCount: number;
  actualWeightKg: number;
  status: string;
  lrNumber?: string | null;
  promisedDeliveryDate?: string | null;
  promisedDeliveryNote?: string;
}

export interface TransporterRow {
  _id: string;
  name: string;
  phone: string;
  coveredCities: string[];
  coveredStates: string[];
  maxVehicleCapacityKg?: number | null;
  claimWindowDays?: number | null;
}

export interface RouteLaneRow {
  _id: string;
  originCity: string;
  originState: string;
  destinationCity: string;
  destinationState: string;
  standardTransitDays?: number | null;
}

export interface DealerRow {
  _id: string;
  name: string;
  city: string;
  state: string;
  phone: string;
}

export interface OverdueSummary {
  overdue: Array<{
    shipmentCode: string;
    destinationCity: string;
    lrNumber: string | null;
    daysOverdue: number;
    driverPhoneNote: string;
  }>;
  missingPromisedDate: Array<{
    shipmentCode: string;
    destinationCity: string;
    status?: string;
  }>;
}

export interface FreightQuoteCalculation {
  quoteId: string;
  transporterId: string;
  transporterName: string;
  chargeableWeightKg: number;
  weightBasis: string;
  baseFreight: number;
  knownExtrasTotal: number;
  missingExtras: string[];
  gstAmount: number;
  gstRateApplied: number | null;
  postGstKnownTotal: number;
  isComplete: boolean;
  isExpired: boolean;
  warnings: string[];
  deadlineEvaluation?: {
    status: string;
    explanation: string;
  };
}

export interface RankedTransporterItem {
  transporterId: string;
  transporterName: string;
  quoteId: string;
  eligible: boolean;
  hardConstraintFailures: string[];
  score: number;
  scoreBreakdown: {
    costScore: number;
    reliabilityScore: number;
    safetyScore: number;
    deadlineScore: number;
  };
  reasons: string[];
  missingDataWarnings: string[];
}

export interface QuoteComparisonPayload {
  status?: string;
  shipment?: {
    shipmentId: string;
    shipmentCode: string;
    shipmentStatus?: string;
    destinationCity: string;
    destinationState: string;
    actualWeightKg: number;
  };
  comparison?: {
    quotesCount: number;
    completeQuotes: FreightQuoteCalculation[];
    incompleteQuotes: FreightQuoteCalculation[];
    expiredQuotes: FreightQuoteCalculation[];
    cheapestCompleteQuoteId: string | null;
    recommendations: string[];
    missingDataNotice: string | null;
  };
  recommendation?: {
    recommendedTransporterName: string | null;
    summary: string;
    rankedEligible: RankedTransporterItem[];
    disqualified: RankedTransporterItem[];
  };
}

export interface InvoiceRecordRow {
  _id: string;
  invoiceNumber: string;
  lrNumber?: string | null;
  transporterName?: string;
  billedBaseFreight: number;
  totalAmount: number;
  gstShown: boolean;
  reviewStatus: string;
  anomalyFlags: string[];
  findings: string[];
  version: number;
}

export interface InvoiceAuditSummary {
  totalInvoices: number;
  verifiedCount: number;
  needsReviewCount: number;
  discrepancyCount: number;
  duplicateLrGroups: Array<{
    lrNumber: string;
    invoiceNumbers: string[];
    combinedAmount: number;
  }>;
  unapprovedCharges: Array<{
    invoiceNumber: string;
    lrNumber: string | null;
    label: string;
    amount: number;
  }>;
  spendSummary: {
    currentPeriodTotal: number;
    previousPeriodTotal: number | null;
    percentChange: number | null;
    gstMissingCount: number;
    plainEnglishDrivers: string[];
  };
}

export interface ClaimRecord {
  _id: string;
  lrNumber?: string | null;
  originalDraftAmount: number;
  approvedAmount?: number | null;
  policyStatus: string;
  approvalStatus: string;
  missingEvidence: string[];
  riskWarnings: string[];
  draftLetter: string;
  rejectionReason?: string;
  version: number;
}

export interface TeamMemberRow {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  role: UserRole;
  userStatus: "ACTIVE" | "LOCKED" | "DISABLED";
  active: boolean;
  linkedTransporterId: string | null;
  linkedTransporterName: string | null;
  linkedDealerId: string | null;
  linkedDealerName: string | null;
}

export interface KnowledgeEntryRow {
  _id: string;
  title: string;
  category:
    | "RATE_RULE"
    | "TRANSPORTER_NOTE"
    | "DEALER_INSTRUCTION"
    | "SOP_POLICY"
    | "GENERAL";
  content: string;
  tags: string[];
  visibility: "INTERNAL_TEAM" | "ALL_ROLES";
  sourceType: "MANUAL_FEED" | "AGENT_FEED";
  createdByRole: string;
  createdAt: string;
  updatedAt: string;
}

export interface HealthSummary {
  ok: boolean;
  mongodb?: {
    connected: boolean;
    database?: string;
    host?: string;
    usingEnvUri?: boolean;
  };
  llmConfigured?: boolean;
  error?: string;
}

export interface BannerNotice {
  tone: "info" | "success" | "error";
  text: string;
}

export type DashboardTab =
  | "BOARD"
  | "MASTER_DATA"
  | "QUOTES"
  | "DOCUMENTS"
  | "CLAIMS"
  | "MESSAGES";
