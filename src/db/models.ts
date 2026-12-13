import mongoose, { Schema, type Model, type Document } from "mongoose";

export type UserRole =
  | "DISPATCH_MANAGER"
  | "COMPANY_OWNER"
  | "TRANSPORTER"
  | "DEALER";

export interface ICompany extends Document {
  name: string;
  originCity: string;
  originState: string;
  defaultClaimWindowDays: number;
  inviteCode?: string;
  createdAt: Date;
  updatedAt: Date;
}

const CompanySchema = new Schema<ICompany>(
  {
    name: { type: String, required: true, trim: true },
    originCity: { type: String, required: true, trim: true },
    originState: { type: String, required: true, trim: true },
    defaultClaimWindowDays: { type: Number, default: 7, min: 1 },
    inviteCode: {
      type: String,
      unique: true,
      sparse: true,
      trim: true,
      uppercase: true,
    },
  },
  { timestamps: true }
);

export interface IUser extends Document {
  email: string;
  passwordHash: string;
  name: string;
  status: "ACTIVE" | "LOCKED" | "DISABLED";
  failedLoginAttempts: number;
  lockedUntil?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const UserSchema = new Schema<IUser>(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    status: { type: String, enum: ["ACTIVE", "LOCKED", "DISABLED"], default: "ACTIVE" },
    failedLoginAttempts: { type: Number, default: 0 },
    lockedUntil: { type: Date, default: null },
  },
  { timestamps: true }
);

export interface ICompanyMembership extends Document {
  companyId: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  role: UserRole;
  linkedTransporterId?: mongoose.Types.ObjectId | null;
  linkedDealerId?: mongoose.Types.ObjectId | null;
  active: boolean;
}

const CompanyMembershipSchema = new Schema<ICompanyMembership>(
  {
    companyId: { type: Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    role: {
      type: String,
      enum: ["DISPATCH_MANAGER", "COMPANY_OWNER", "TRANSPORTER", "DEALER"],
      required: true,
    },
    linkedTransporterId: { type: Schema.Types.ObjectId, ref: "Transporter", default: null },
    linkedDealerId: { type: Schema.Types.ObjectId, ref: "Dealer", default: null },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);
CompanyMembershipSchema.index({ companyId: 1, userId: 1 }, { unique: true });

export interface IRouteLane extends Document {
  companyId: mongoose.Types.ObjectId;
  originCity: string;
  originState: string;
  destinationCity: string;
  destinationState: string;
  standardTransitDays?: number | null;
  notes?: string;
  active: boolean;
}

const RouteLaneSchema = new Schema<IRouteLane>(
  {
    companyId: { type: Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    originCity: { type: String, required: true, trim: true },
    originState: { type: String, required: true, trim: true },
    destinationCity: { type: String, required: true, trim: true },
    destinationState: { type: String, required: true, trim: true },
    standardTransitDays: { type: Number, default: null },
    notes: { type: String, default: "" },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);
RouteLaneSchema.index(
  { companyId: 1, destinationCity: 1, destinationState: 1 },
  { unique: true }
);

export interface ITransporter extends Document {
  companyId: mongoose.Types.ObjectId;
  name: string;
  phone: string;
  officeHours?: string;
  coveredCities: string[];
  coveredStates: string[];
  maxVehicleCapacityKg?: number | null;
  claimWindowDays?: number | null;
  claimPolicyNotes?: string;
  active: boolean;
  version: number;
}

const TransporterSchema = new Schema<ITransporter>(
  {
    companyId: { type: Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    name: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    officeHours: { type: String, default: "" },
    coveredCities: [{ type: String, trim: true }],
    coveredStates: [{ type: String, trim: true }],
    maxVehicleCapacityKg: { type: Number, default: null },
    claimWindowDays: { type: Number, default: null },
    claimPolicyNotes: { type: String, default: "" },
    active: { type: Boolean, default: true },
    version: { type: Number, default: 1 },
  },
  { timestamps: true }
);
TransporterSchema.index({ companyId: 1, name: 1 }, { unique: true });

export interface IDealer extends Document {
  companyId: mongoose.Types.ObjectId;
  name: string;
  city: string;
  state: string;
  phone: string;
  email?: string;
  gstin?: string;
}

const DealerSchema = new Schema<IDealer>(
  {
    companyId: { type: Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    name: { type: String, required: true, trim: true },
    city: { type: String, required: true, trim: true },
    state: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    email: { type: String, default: "", lowercase: true, trim: true },
    gstin: { type: String, default: "", trim: true },
  },
  { timestamps: true }
);

export interface IVehicle extends Document {
  companyId: mongoose.Types.ObjectId;
  transporterId: mongoose.Types.ObjectId;
  registrationNo: string;
  vehicleType: string;
  capacityKg: number;
  active: boolean;
}

const VehicleSchema = new Schema<IVehicle>(
  {
    companyId: { type: Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    transporterId: { type: Schema.Types.ObjectId, ref: "Transporter", required: true, index: true },
    registrationNo: { type: String, required: true, uppercase: true, trim: true },
    vehicleType: { type: String, required: true, trim: true },
    capacityKg: { type: Number, required: true, min: 1 },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

export interface IShipment extends Document {
  companyId: mongoose.Types.ObjectId;
  shipmentCode: string;
  dealerId?: mongoose.Types.ObjectId | null;
  dealerName: string;
  originCity: string;
  originState: string;
  destinationCity: string;
  destinationState: string;
  cargoDescription: string;
  itemCount: number;
  actualWeightKg: number;
  volumetricWeightKg?: number | null;
  status:
    | "DRAFT"
    | "QUOTED"
    | "BOOKED"
    | "PICKED_UP"
    | "IN_TRANSIT"
    | "DELAYED"
    | "DELIVERED"
    | "DAMAGED_REPORTED"
    | "CLOSED";
  dispatchDate?: Date | null;
  promisedDeliveryDate?: Date | null;
  promisedDeliveryNote?: string;
  requiredByDate?: Date | null;
  requiredByStrictBefore?: boolean;
  actualDeliveryDate?: Date | null;
  assignedTransporterId?: mongoose.Types.ObjectId | null;
  lrNumber?: string | null;
  lrHasDamageRemark: boolean;
  lrRemarks?: string;
  driverPhoneNote?: string;
  splits: Array<{
    vehicleNo?: string;
    lrNumber?: string;
    weightKg: number;
    freightCost: number;
  }>;
  latestEventAt?: Date | null;
  version: number;
}

const ShipmentSchema = new Schema<IShipment>(
  {
    companyId: { type: Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    shipmentCode: { type: String, required: true, uppercase: true, trim: true },
    dealerId: { type: Schema.Types.ObjectId, ref: "Dealer", default: null, index: true },
    dealerName: { type: String, required: true, trim: true },
    originCity: { type: String, required: true, trim: true },
    originState: { type: String, required: true, trim: true },
    destinationCity: { type: String, required: true, trim: true },
    destinationState: { type: String, required: true, trim: true },
    cargoDescription: { type: String, required: true, trim: true },
    itemCount: { type: Number, required: true, min: 1 },
    actualWeightKg: { type: Number, required: true, min: 0.1 },
    volumetricWeightKg: { type: Number, default: null },
    status: {
      type: String,
      enum: [
        "DRAFT",
        "QUOTED",
        "BOOKED",
        "PICKED_UP",
        "IN_TRANSIT",
        "DELAYED",
        "DELIVERED",
        "DAMAGED_REPORTED",
        "CLOSED",
      ],
      default: "DRAFT",
      index: true,
    },
    dispatchDate: { type: Date, default: null },
    promisedDeliveryDate: { type: Date, default: null },
    promisedDeliveryNote: { type: String, default: "" },
    requiredByDate: { type: Date, default: null },
    requiredByStrictBefore: { type: Boolean, default: false },
    actualDeliveryDate: { type: Date, default: null },
    assignedTransporterId: { type: Schema.Types.ObjectId, ref: "Transporter", default: null, index: true },
    lrNumber: { type: String, default: null, uppercase: true, trim: true },
    lrHasDamageRemark: { type: Boolean, default: false },
    lrRemarks: { type: String, default: "" },
    driverPhoneNote: { type: String, default: "" },
    splits: [
      {
        vehicleNo: String,
        lrNumber: String,
        weightKg: { type: Number, required: true },
        freightCost: { type: Number, required: true },
      },
    ],
    latestEventAt: { type: Date, default: null },
    version: { type: Number, default: 1 },
  },
  { timestamps: true }
);
ShipmentSchema.index({ companyId: 1, shipmentCode: 1 }, { unique: true });
// Non-unique so ambiguous/duplicate LR numbers across shipments are detected cleanly
ShipmentSchema.index({ companyId: 1, lrNumber: 1 });

export interface ITransporterQuotation extends Document {
  companyId: mongoose.Types.ObjectId;
  shipmentId: mongoose.Types.ObjectId;
  transporterId: mongoose.Types.ObjectId;
  pricingType: "PER_KG" | "FLAT";
  ratePerKg?: number | null;
  flatAmount?: number | null;
  minChargeableWeightKg?: number | null;
  minFlatCharge?: number | null;
  doorDeliveryIncluded: boolean;
  doorDeliveryCharge?: number | null;
  loadingIncluded: boolean;
  loadingCharge?: number | null;
  unloadingIncluded: boolean;
  unloadingCharge?: number | null;
  otherExtras: Array<{ label: string; amount?: number | null; included: boolean }>;
  gstIncluded: boolean;
  gstRatePercent?: number | null;
  departureDate?: Date | null;
  transitMinDays?: number | null;
  transitMaxDays?: number | null;
  validUntil?: Date | null;
  quoteVersion: number;
  previousRatePerKg?: number | null;
  previousFlatAmount?: number | null;
  status: "OPEN" | "SELECTED" | "EXPIRED" | "SUPERSEDED";
  source: "MANUAL" | "PORTAL" | "WHATSAPP";
  notes?: string;
}

const TransporterQuotationSchema = new Schema<ITransporterQuotation>(
  {
    companyId: { type: Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    shipmentId: { type: Schema.Types.ObjectId, ref: "Shipment", required: true, index: true },
    transporterId: { type: Schema.Types.ObjectId, ref: "Transporter", required: true, index: true },
    pricingType: { type: String, enum: ["PER_KG", "FLAT"], required: true },
    ratePerKg: { type: Number, default: null },
    flatAmount: { type: Number, default: null },
    minChargeableWeightKg: { type: Number, default: null },
    minFlatCharge: { type: Number, default: null },
    doorDeliveryIncluded: { type: Boolean, default: true },
    doorDeliveryCharge: { type: Number, default: null },
    loadingIncluded: { type: Boolean, default: true },
    loadingCharge: { type: Number, default: null },
    unloadingIncluded: { type: Boolean, default: true },
    unloadingCharge: { type: Number, default: null },
    otherExtras: [{ label: String, amount: Number, included: Boolean }],
    gstIncluded: { type: Boolean, default: false },
    gstRatePercent: { type: Number, default: null },
    departureDate: { type: Date, default: null },
    transitMinDays: { type: Number, default: null },
    transitMaxDays: { type: Number, default: null },
    validUntil: { type: Date, default: null },
    quoteVersion: { type: Number, default: 1 },
    previousRatePerKg: { type: Number, default: null },
    previousFlatAmount: { type: Number, default: null },
    status: {
      type: String,
      enum: ["OPEN", "SELECTED", "EXPIRED", "SUPERSEDED"],
      default: "OPEN",
    },
    source: { type: String, enum: ["MANUAL", "PORTAL", "WHATSAPP"], default: "MANUAL" },
    notes: { type: String, default: "" },
  },
  { timestamps: true }
);

export interface IShipmentStatusUpdate extends Document {
  companyId: mongoose.Types.ObjectId;
  shipmentId: mongoose.Types.ObjectId;
  reportedByUserId: mongoose.Types.ObjectId;
  reportedByRole: UserRole;
  rawMessage: string;
  extractedStatus: string;
  location?: string;
  delayReason?: string;
  estimatedDeliveryDate?: Date | null;
  reportedAt: Date;
  outOfOrderFlag: boolean;
  idempotencyKey?: string;
}

const ShipmentStatusUpdateSchema = new Schema<IShipmentStatusUpdate>(
  {
    companyId: { type: Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    shipmentId: { type: Schema.Types.ObjectId, ref: "Shipment", required: true, index: true },
    reportedByUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    reportedByRole: {
      type: String,
      enum: ["DISPATCH_MANAGER", "COMPANY_OWNER", "TRANSPORTER", "DEALER"],
      required: true,
    },
    rawMessage: { type: String, default: "" },
    extractedStatus: { type: String, required: true },
    location: { type: String, default: "" },
    delayReason: { type: String, default: "" },
    estimatedDeliveryDate: { type: Date, default: null },
    reportedAt: { type: Date, required: true },
    outOfOrderFlag: { type: Boolean, default: false },
    idempotencyKey: { type: String, default: undefined },
  },
  { timestamps: true }
);
ShipmentStatusUpdateSchema.index(
  { companyId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } }
);

export interface IDocumentRecord extends Document {
  companyId: mongoose.Types.ObjectId;
  uploadedByUserId: mongoose.Types.ObjectId;
  docType: "INVOICE_PDF" | "LR" | "QUOTATION" | "EXCEL_HISTORY" | "DAMAGE_PHOTO";
  originalFilename: string;
  mimeType: string;
  sizeBytes: number;
  sha256Hash: string;
  storagePath: string;
  processingStatus:
    | "PENDING_STORAGE"
    | "EXTRACTED"
    | "NEEDS_REVIEW"
    | "FAILED_CORRUPTED"
    | "FAILED_PASSWORD_PROTECTED"
    | "FAILED_POOR_QUALITY";
  pageCount: number;
  splitChildCount: number;
  ocrConfidence?: number | null;
  rawTextSnippet?: string;
  failureReason?: string;
  linkedShipmentId?: mongoose.Types.ObjectId | null;
}

const DocumentRecordSchema = new Schema<IDocumentRecord>(
  {
    companyId: { type: Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    uploadedByUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    docType: {
      type: String,
      enum: ["INVOICE_PDF", "LR", "QUOTATION", "EXCEL_HISTORY", "DAMAGE_PHOTO"],
      required: true,
    },
    originalFilename: { type: String, required: true },
    mimeType: { type: String, required: true },
    sizeBytes: { type: Number, required: true },
    sha256Hash: { type: String, required: true },
    storagePath: { type: String, required: true },
    processingStatus: {
      type: String,
      enum: [
        "PENDING_STORAGE",
        "EXTRACTED",
        "NEEDS_REVIEW",
        "FAILED_CORRUPTED",
        "FAILED_PASSWORD_PROTECTED",
        "FAILED_POOR_QUALITY",
      ],
      default: "PENDING_STORAGE",
    },
    pageCount: { type: Number, default: 1 },
    splitChildCount: { type: Number, default: 0 },
    ocrConfidence: { type: Number, default: null },
    rawTextSnippet: { type: String, default: "" },
    failureReason: { type: String, default: "" },
    linkedShipmentId: { type: Schema.Types.ObjectId, ref: "Shipment", default: null },
  },
  { timestamps: true }
);
DocumentRecordSchema.index({ companyId: 1, sha256Hash: 1 }, { unique: true });

export interface IUploadSession extends Document {
  companyId: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  uploadSessionId: string;
  originalFilename: string;
  totalSizeBytes: number;
  totalChunks: number;
  receivedChunks: number[];
  tempDir: string;
  status: "IN_PROGRESS" | "COMPLETED" | "EXPIRED";
}

const UploadSessionSchema = new Schema<IUploadSession>(
  {
    companyId: { type: Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    uploadSessionId: { type: String, required: true, unique: true },
    originalFilename: { type: String, required: true },
    totalSizeBytes: { type: Number, required: true },
    totalChunks: { type: Number, required: true },
    receivedChunks: [{ type: Number }],
    tempDir: { type: String, required: true },
    status: { type: String, enum: ["IN_PROGRESS", "COMPLETED", "EXPIRED"], default: "IN_PROGRESS" },
  },
  { timestamps: true }
);

export interface IInvoice extends Document {
  companyId: mongoose.Types.ObjectId;
  documentId?: mongoose.Types.ObjectId | null;
  splitIndex: number;
  invoiceNumber: string;
  lrNumber?: string | null;
  shipmentId?: mongoose.Types.ObjectId | null;
  transporterId?: mongoose.Types.ObjectId | null;
  transporterName?: string;
  billingPeriod?: string;
  invoiceDate?: Date | null;
  deliveryDate?: Date | null;
  billedBaseFreight: number;
  extraCharges: Array<{ label: string; amount: number; agreedTo?: boolean | null }>;
  gstShown: boolean;
  cgst?: number | null;
  sgst?: number | null;
  igst?: number | null;
  totalAmount: number;
  ocrConfidence?: number | null;
  handwrittenDetected: boolean;
  reviewStatus: "NEEDS_REVIEW" | "VERIFIED" | "DISCREPANCY_FLAGGED" | "APPROVED";
  anomalyFlags: string[];
  findings: string[];
  version: number;
}

const InvoiceSchema = new Schema<IInvoice>(
  {
    companyId: { type: Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    documentId: { type: Schema.Types.ObjectId, ref: "DocumentRecord", default: null },
    splitIndex: { type: Number, default: 0 },
    invoiceNumber: { type: String, required: true, trim: true },
    lrNumber: { type: String, default: null, uppercase: true, trim: true },
    shipmentId: { type: Schema.Types.ObjectId, ref: "Shipment", default: null, index: true },
    transporterId: { type: Schema.Types.ObjectId, ref: "Transporter", default: null, index: true },
    transporterName: { type: String, default: "" },
    billingPeriod: { type: String, default: "CURRENT_QUARTER", index: true },
    invoiceDate: { type: Date, default: null },
    deliveryDate: { type: Date, default: null },
    billedBaseFreight: { type: Number, required: true },
    extraCharges: [{ label: String, amount: Number, agreedTo: Boolean }],
    gstShown: { type: Boolean, default: false },
    cgst: { type: Number, default: null },
    sgst: { type: Number, default: null },
    igst: { type: Number, default: null },
    totalAmount: { type: Number, required: true },
    ocrConfidence: { type: Number, default: 1 },
    handwrittenDetected: { type: Boolean, default: false },
    reviewStatus: {
      type: String,
      enum: ["NEEDS_REVIEW", "VERIFIED", "DISCREPANCY_FLAGGED", "APPROVED"],
      default: "NEEDS_REVIEW",
    },
    anomalyFlags: [{ type: String }],
    findings: [{ type: String }],
    version: { type: Number, default: 1 },
  },
  { timestamps: true }
);
InvoiceSchema.index({ companyId: 1, lrNumber: 1 });

export interface IDamageReport extends Document {
  companyId: mongoose.Types.ObjectId;
  shipmentId: mongoose.Types.ObjectId;
  reportedByUserId: mongoose.Types.ObjectId;
  reportedByRole: UserRole;
  reportedAt: Date;
  damagedItems: Array<{
    itemName: string;
    quantityDamaged: number;
    unit?: string;
    description: string;
    estimatedLossAmount?: number;
  }>;
  photoDocumentIds: mongoose.Types.ObjectId[];
  notes?: string;
  transporterDispute?: {
    disputedAt: Date;
    reason: string;
    evidenceDocIds: mongoose.Types.ObjectId[];
  } | null;
}

const DamageReportSchema = new Schema<IDamageReport>(
  {
    companyId: { type: Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    shipmentId: { type: Schema.Types.ObjectId, ref: "Shipment", required: true, index: true },
    reportedByUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    reportedByRole: {
      type: String,
      enum: ["DISPATCH_MANAGER", "COMPANY_OWNER", "TRANSPORTER", "DEALER"],
      required: true,
    },
    reportedAt: { type: Date, default: Date.now },
    damagedItems: [
      {
        itemName: { type: String, required: true },
        quantityDamaged: { type: Number, required: true },
        unit: String,
        description: { type: String, required: true },
        estimatedLossAmount: Number,
      },
    ],
    photoDocumentIds: [{ type: Schema.Types.ObjectId, ref: "DocumentRecord" }],
    notes: { type: String, default: "" },
    transporterDispute: {
      type: {
        disputedAt: Date,
        reason: String,
        evidenceDocIds: [{ type: Schema.Types.ObjectId, ref: "DocumentRecord" }],
      },
      default: null,
    },
  },
  { timestamps: true }
);

export interface IClaim extends Document {
  companyId: mongoose.Types.ObjectId;
  shipmentId: mongoose.Types.ObjectId;
  damageReportId?: mongoose.Types.ObjectId | null;
  transporterId?: mongoose.Types.ObjectId | null;
  lrNumber?: string | null;
  originalDraftAmount: number;
  approvedAmount?: number | null;
  missingEvidence: string[];
  riskWarnings: string[];
  policyStatus: "WITHIN_WINDOW" | "POTENTIALLY_EXPIRED" | "UNKNOWN_POLICY";
  approvalStatus:
    | "DRAFT"
    | "PENDING_APPROVAL"
    | "APPROVED"
    | "REJECTED"
    | "EXPIRED"
    | "DISPUTED"
    | "SUBMITTED";
  approvedByUserId?: mongoose.Types.ObjectId | null;
  rejectionReason?: string;
  approvalExpiresAt?: Date | null;
  draftLetter: string;
  submissionOperationId?: string | null;
  version: number;
}

const ClaimSchema = new Schema<IClaim>(
  {
    companyId: { type: Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    shipmentId: { type: Schema.Types.ObjectId, ref: "Shipment", required: true, index: true },
    damageReportId: { type: Schema.Types.ObjectId, ref: "DamageReport", default: null },
    transporterId: { type: Schema.Types.ObjectId, ref: "Transporter", default: null },
    lrNumber: { type: String, default: null },
    originalDraftAmount: { type: Number, required: true, min: 0 },
    approvedAmount: { type: Number, default: null },
    missingEvidence: [{ type: String }],
    riskWarnings: [{ type: String }],
    policyStatus: {
      type: String,
      enum: ["WITHIN_WINDOW", "POTENTIALLY_EXPIRED", "UNKNOWN_POLICY"],
      default: "UNKNOWN_POLICY",
    },
    approvalStatus: {
      type: String,
      enum: [
        "DRAFT",
        "PENDING_APPROVAL",
        "APPROVED",
        "REJECTED",
        "EXPIRED",
        "DISPUTED",
        "SUBMITTED",
      ],
      default: "DRAFT",
    },
    approvedByUserId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    rejectionReason: { type: String, default: "" },
    approvalExpiresAt: { type: Date, default: null },
    draftLetter: { type: String, default: "" },
    submissionOperationId: { type: String, default: null },
    version: { type: Number, default: 1 },
  },
  { timestamps: true }
);
ClaimSchema.index(
  { companyId: 1, shipmentId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      approvalStatus: { $in: ["DRAFT", "PENDING_APPROVAL", "APPROVED", "SUBMITTED", "DISPUTED"] },
    },
  }
);

export interface IOutboundAction extends Document {
  companyId: mongoose.Types.ObjectId;
  operationId: string;
  actionType: "BOOKING_CONFIRMATION" | "CLAIM_SUBMISSION" | "WHATSAPP_FOLLOWUP" | "DEALER_UPDATE";
  targetId: string;
  recipientContact: string;
  messageBody: string;
  status: "PENDING" | "SENT" | "UNKNOWN_TIMEOUT" | "FAILED" | "CONFIRMED" | "REJECTED";
  attempts: number;
  lastError?: string;
  createdByUserId: mongoose.Types.ObjectId;
  approvedByUserId?: mongoose.Types.ObjectId | null;
  expiresAt?: Date | null;
}

const OutboundActionSchema = new Schema<IOutboundAction>(
  {
    companyId: { type: Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    operationId: { type: String, required: true, unique: true },
    actionType: {
      type: String,
      enum: ["BOOKING_CONFIRMATION", "CLAIM_SUBMISSION", "WHATSAPP_FOLLOWUP", "DEALER_UPDATE"],
      required: true,
    },
    targetId: { type: String, required: true },
    recipientContact: { type: String, required: true },
    messageBody: { type: String, required: true },
    status: {
      type: String,
      enum: ["PENDING", "SENT", "UNKNOWN_TIMEOUT", "FAILED", "CONFIRMED", "REJECTED"],
      default: "PENDING",
    },
    attempts: { type: Number, default: 0 },
    lastError: { type: String, default: "" },
    createdByUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    approvedByUserId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    expiresAt: { type: Date, default: null },
  },
  { timestamps: true }
);

export type KnowledgeCategory =
  | "RATE_RULE"
  | "TRANSPORTER_NOTE"
  | "DEALER_INSTRUCTION"
  | "SOP_POLICY"
  | "GENERAL";

export type KnowledgeVisibility = "INTERNAL_TEAM" | "ALL_ROLES";

export interface IKnowledgeEntry extends Document {
  companyId: mongoose.Types.ObjectId;
  title: string;
  category: KnowledgeCategory;
  content: string;
  tags: string[];
  visibility: KnowledgeVisibility;
  sourceType: "MANUAL_FEED" | "AGENT_FEED";
  promptInjectionSignals: string[];
  createdByUserId: mongoose.Types.ObjectId;
  createdByRole: string;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const KnowledgeEntrySchema = new Schema<IKnowledgeEntry>(
  {
    companyId: {
      type: Schema.Types.ObjectId,
      ref: "Company",
      required: true,
      index: true,
    },
    title: { type: String, required: true, trim: true, maxlength: 140 },
    category: {
      type: String,
      enum: [
        "RATE_RULE",
        "TRANSPORTER_NOTE",
        "DEALER_INSTRUCTION",
        "SOP_POLICY",
        "GENERAL",
      ],
      default: "GENERAL",
    },
    content: { type: String, required: true, trim: true, maxlength: 20_000 },
    tags: { type: [String], default: [] },
    visibility: {
      type: String,
      enum: ["INTERNAL_TEAM", "ALL_ROLES"],
      default: "INTERNAL_TEAM",
    },
    sourceType: {
      type: String,
      enum: ["MANUAL_FEED", "AGENT_FEED"],
      default: "MANUAL_FEED",
    },
    promptInjectionSignals: { type: [String], default: [] },
    createdByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    createdByRole: { type: String, required: true },
    active: { type: Boolean, default: true, index: true },
  },
  { timestamps: true }
);
KnowledgeEntrySchema.index({ companyId: 1, active: 1, updatedAt: -1 });

export interface IAuditLog extends Document {
  companyId: mongoose.Types.ObjectId;
  actorUserId?: mongoose.Types.ObjectId | null;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId: string;
  beforeSnapshot?: Record<string, unknown> | null;
  afterSnapshot?: Record<string, unknown> | null;
  metadata?: Record<string, unknown>;
}

const AuditLogSchema = new Schema<IAuditLog>(
  {
    companyId: { type: Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    actorUserId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    actorRole: { type: String, required: true },
    action: { type: String, required: true },
    resourceType: { type: String, required: true },
    resourceId: { type: String, required: true },
    beforeSnapshot: { type: Schema.Types.Mixed, default: null },
    afterSnapshot: { type: Schema.Types.Mixed, default: null },
    metadata: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true }
);

function getModel<T extends Document>(name: string, schema: Schema<T>): Model<T> {
  const existing = mongoose.models[name];
  if (existing) {
    // In dev/HMR, refresh cached model if new schema paths were added to avoid strict-mode stripping.
    const hasMissingPath = Object.keys(schema.paths).some(
      (pathKey) => !existing.schema.path(pathKey)
    );
    if (hasMissingPath) {
      mongoose.deleteModel(name);
    } else {
      return existing as Model<T>;
    }
  }
  return mongoose.model<T>(name, schema);
}

export const CompanyModel = getModel<ICompany>("Company", CompanySchema);
export const UserModel = getModel<IUser>("User", UserSchema);
export const CompanyMembershipModel = getModel<ICompanyMembership>(
  "CompanyMembership",
  CompanyMembershipSchema
);
export const RouteLaneModel = getModel<IRouteLane>("RouteLane", RouteLaneSchema);
export const TransporterModel = getModel<ITransporter>("Transporter", TransporterSchema);
export const DealerModel = getModel<IDealer>("Dealer", DealerSchema);
export const VehicleModel = getModel<IVehicle>("Vehicle", VehicleSchema);
export const ShipmentModel = getModel<IShipment>("Shipment", ShipmentSchema);
export const TransporterQuotationModel = getModel<ITransporterQuotation>(
  "TransporterQuotation",
  TransporterQuotationSchema
);
export const ShipmentStatusUpdateModel = getModel<IShipmentStatusUpdate>(
  "ShipmentStatusUpdate",
  ShipmentStatusUpdateSchema
);
export const DocumentRecordModel = getModel<IDocumentRecord>(
  "DocumentRecord",
  DocumentRecordSchema
);
export const UploadSessionModel = getModel<IUploadSession>(
  "UploadSession",
  UploadSessionSchema
);
export const InvoiceModel = getModel<IInvoice>("Invoice", InvoiceSchema);
export const DamageReportModel = getModel<IDamageReport>(
  "DamageReport",
  DamageReportSchema
);
export const ClaimModel = getModel<IClaim>("Claim", ClaimSchema);
export const OutboundActionModel = getModel<IOutboundAction>(
  "OutboundAction",
  OutboundActionSchema
);
export const KnowledgeEntryModel = getModel<IKnowledgeEntry>(
  "KnowledgeEntry",
  KnowledgeEntrySchema
);
export const AuditLogModel = getModel<IAuditLog>("AuditLog", AuditLogSchema);
