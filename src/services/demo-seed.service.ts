import mongoose from "mongoose";
import { connectToDatabase } from "@/db/connection";
import {
  AuditLogModel,
  ClaimModel,
  CompanyMembershipModel,
  CompanyModel,
  DamageReportModel,
  DealerModel,
  DocumentRecordModel,
  InvoiceModel,
  OutboundActionModel,
  RouteLaneModel,
  ShipmentModel,
  ShipmentStatusUpdateModel,
  TransporterModel,
  TransporterQuotationModel,
  UploadSessionModel,
  UserModel,
  VehicleModel,
} from "@/db/models";
import { hashPassword } from "@/auth/session";

/**
 * Optional demo/eval dataset matching the 6 scenarios + 42 last-quarter invoices
 * from the Problem 10 PDF. Never hardcoded into application business logic—
 * Sunita can also feed or clear her own company data dynamically.
 */
export async function seedDemoWorkspace(options?: { reset?: boolean }) {
  await connectToDatabase();

  if (options?.reset) {
    await Promise.all([
      CompanyModel.deleteMany({}),
      UserModel.deleteMany({}),
      CompanyMembershipModel.deleteMany({}),
      RouteLaneModel.deleteMany({}),
      TransporterModel.deleteMany({}),
      DealerModel.deleteMany({}),
      VehicleModel.deleteMany({}),
      ShipmentModel.deleteMany({}),
      TransporterQuotationModel.deleteMany({}),
      ShipmentStatusUpdateModel.deleteMany({}),
      DocumentRecordModel.deleteMany({}),
      UploadSessionModel.deleteMany({}),
      InvoiceModel.deleteMany({}),
      DamageReportModel.deleteMany({}),
      ClaimModel.deleteMany({}),
      OutboundActionModel.deleteMany({}),
      AuditLogModel.deleteMany({}),
    ]);
  }

  let company = await CompanyModel.findOne({
    name: "Kolhapur Pumps & Motors Pvt. Ltd. (Demo)",
  });

  if (!company) {
    company = await CompanyModel.create({
      name: "Kolhapur Pumps & Motors Pvt. Ltd. (Demo)",
      originCity: "Kolhapur",
      originState: "Maharashtra",
      defaultClaimWindowDays: 7,
    });
  }

  const companyId = company._id;
  const demoPasswordHash = await hashPassword("DemoPass@2026");

  // Create demo users for all 4 roles
  const ensureUser = async (email: string, name: string) => {
    let user = await UserModel.findOne({ email });
    if (!user) {
      user = await UserModel.create({
        email,
        passwordHash: demoPasswordHash,
        name,
        status: "ACTIVE",
      });
    }
    return user;
  };

  const sunita = await ensureUser("sunita@kolhapurpumps.demo", "Sunita Deshmukh");
  const owner = await ensureUser("owner@kolhapurpumps.demo", "Rajesh Kulkarni (Owner)");
  const ganeshUser = await ensureUser("ganesh@transporter.demo", "Ganesh Roadlines Ops");
  const suratDealerUser = await ensureUser("surat@dealer.demo", "Surat Industrial Dealers");

  // Route lanes
  const lanes = [
    { destinationCity: "Hubballi", destinationState: "Karnataka", standardTransitDays: 2 },
    { destinationCity: "Surat", destinationState: "Gujarat", standardTransitDays: 2 },
    { destinationCity: "Hyderabad", destinationState: "Telangana", standardTransitDays: 2 },
    { destinationCity: "Indore", destinationState: "Madhya Pradesh", standardTransitDays: 3 },
    { destinationCity: "Belagavi", destinationState: "Karnataka", standardTransitDays: 1 },
  ];
  for (const lane of lanes) {
    await RouteLaneModel.updateOne(
      { companyId, destinationCity: lane.destinationCity, destinationState: lane.destinationState },
      {
        $setOnInsert: {
          originCity: "Kolhapur",
          originState: "Maharashtra",
          standardTransitDays: lane.standardTransitDays,
          active: true,
        },
      },
      { upsert: true }
    );
  }

  // Transporters (fictional PDF test data)
  const ensureTransporter = async (data: {
    name: string;
    phone: string;
    officeHours: string;
    coveredCities: string[];
    coveredStates: string[];
    maxVehicleCapacityKg: number;
    claimWindowDays: number;
    claimPolicyNotes: string;
  }) => {
    let t = await TransporterModel.findOne({ companyId, name: data.name });
    if (!t) {
      t = await TransporterModel.create({ companyId, ...data, active: true });
    }
    return t;
  };

  const ganesh = await ensureTransporter({
    name: "Ganesh Roadlines",
    phone: "+91-9800000101",
    officeHours: "Pune office 9am-6pm (unanswered after 6pm)",
    coveredCities: ["Hubballi", "Hyderabad", "Belagavi"],
    coveredStates: ["Karnataka", "Telangana"],
    maxVehicleCapacityKg: 3000,
    claimWindowDays: 7,
    claimPolicyNotes: "Standard 7-day damage notification window",
  });

  const vijay = await ensureTransporter({
    name: "Vijay Transport",
    phone: "+91-9800000102",
    officeHours: "9am-7pm",
    coveredCities: ["Surat", "Ahmedabad"],
    coveredStates: ["Gujarat"],
    maxVehicleCapacityKg: 2500,
    claimWindowDays: 7,
    claimPolicyNotes: "Claim window 7 days per 2023 message; requires LR remark & photos",
  });

  const sai = await ensureTransporter({
    name: "Sai Cargo",
    phone: "+91-9800000103",
    officeHours: "9am-6pm",
    coveredCities: ["Hyderabad", "Indore"],
    coveredStates: ["Telangana", "Madhya Pradesh"],
    maxVehicleCapacityKg: 2500,
    claimWindowDays: 7,
    claimPolicyNotes: "Door delivery billed separately unless agreed",
  });

  const om = await ensureTransporter({
    name: "Om Logistics",
    phone: "+91-9800000104",
    officeHours: "9am-6pm",
    coveredCities: ["Hyderabad", "Pune"],
    coveredStates: ["Telangana", "Maharashtra"],
    maxVehicleCapacityKg: 4000,
    claimWindowDays: 10,
    claimPolicyNotes: "1 tonne (1000 kg) minimum chargeable weight on part-load",
  });

  // Dealers
  const ensureDealer = async (name: string, city: string, state: string, phone: string) => {
    let d = await DealerModel.findOne({ companyId, name });
    if (!d) {
      d = await DealerModel.create({ companyId, name, city, state, phone });
    }
    return d;
  };

  const hubballiDealer = await ensureDealer("Hubballi Agro Pumps", "Hubballi", "Karnataka", "+91-9811110001");
  const suratDealer = await ensureDealer("Surat Motor Works", "Surat", "Gujarat", "+91-9811110002");
  const hydDealer = await ensureDealer("Deccan Pump House", "Hyderabad", "Telangana", "+91-9811110003");
  const indoreDealer = await ensureDealer("Malwa Motors", "Indore", "Madhya Pradesh", "+91-9811110004");
  const belagaviDealer = await ensureDealer("Belagavi Spares Center", "Belagavi", "Karnataka", "+91-9811110005");

  // Memberships
  const ensureMembership = async (
    userId: mongoose.Types.ObjectId,
    role: "DISPATCH_MANAGER" | "COMPANY_OWNER" | "TRANSPORTER" | "DEALER",
    linkedTransporterId?: mongoose.Types.ObjectId | null,
    linkedDealerId?: mongoose.Types.ObjectId | null
  ) => {
    await CompanyMembershipModel.updateOne(
      { companyId, userId },
      {
        $setOnInsert: {
          role,
          linkedTransporterId: linkedTransporterId ?? null,
          linkedDealerId: linkedDealerId ?? null,
          active: true,
        },
      },
      { upsert: true }
    );
  };

  await ensureMembership(sunita._id, "DISPATCH_MANAGER");
  await ensureMembership(owner._id, "COMPANY_OWNER");
  await ensureMembership(ganeshUser._id, "TRANSPORTER", ganesh._id, null);
  await ensureMembership(suratDealerUser._id, "DEALER", null, suratDealer._id);

  // Also create a second isolated company to verify cross-tenant protection
  let otherCompany = await CompanyModel.findOne({ name: "Pune Valves Corp (Isolated)" });
  if (!otherCompany) {
    otherCompany = await CompanyModel.create({
      name: "Pune Valves Corp (Isolated)",
      originCity: "Pune",
      originState: "Maharashtra",
      defaultClaimWindowDays: 7,
    });
  }
  const otherUser = await ensureUser("other@punevalves.demo", "Other Tenant Manager");
  await CompanyMembershipModel.updateOne(
    { companyId: otherCompany._id, userId: otherUser._id },
    { $setOnInsert: { role: "DISPATCH_MANAGER", active: true } },
    { upsert: true }
  );

  const now = new Date();
  const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
  const daysAhead = (n: number) => new Date(now.getTime() + n * 86_400_000);

  // 1. Hubballi overdue shipment
  const existingHubballi = await ShipmentModel.findOne({ companyId, shipmentCode: "SH-HUB-01" });
  if (!existingHubballi) {
    await ShipmentModel.create({
      companyId,
      shipmentCode: "SH-HUB-01",
      dealerId: hubballiDealer._id,
      dealerName: hubballiDealer.name,
      originCity: "Kolhapur",
      originState: "Maharashtra",
      destinationCity: "Hubballi",
      destinationState: "Karnataka",
      cargoDescription: "18 submersible pumps",
      itemCount: 18,
      actualWeightKg: 640,
      status: "DELAYED",
      dispatchDate: daysAgo(7),
      promisedDeliveryDate: daysAgo(4),
      promisedDeliveryNote: "Thursday tak pahunch jayega (verbal)",
      assignedTransporterId: ganesh._id,
      lrNumber: "GR-4471",
      driverPhoneNote: "Driver phone switched off",
    });
  }

  // 2. Surat damaged shipment
  let suratShip = await ShipmentModel.findOne({ companyId, shipmentCode: "SH-SUR-02" });
  if (!suratShip) {
    suratShip = await ShipmentModel.create({
      companyId,
      shipmentCode: "SH-SUR-02",
      dealerId: suratDealer._id,
      dealerName: suratDealer.name,
      originCity: "Kolhapur",
      originState: "Maharashtra",
      destinationCity: "Surat",
      destinationState: "Gujarat",
      cargoDescription: "6 induction motors",
      itemCount: 6,
      actualWeightKg: 210,
      status: "DAMAGED_REPORTED",
      dispatchDate: daysAgo(6),
      promisedDeliveryDate: daysAgo(3),
      actualDeliveryDate: daysAgo(2),
      assignedTransporterId: vijay._id,
      lrNumber: "VJ-8821",
      lrHasDamageRemark: false,
      lrRemarks: "No damaged remark on LR copy",
    });

    await DamageReportModel.create({
      companyId,
      shipmentId: suratShip._id,
      reportedByUserId: suratDealerUser._id,
      reportedByRole: "DEALER",
      reportedAt: daysAgo(1),
      damagedItems: [
        {
          itemName: "Induction Motor Housing",
          quantityDamaged: 2,
          unit: "units",
          description: "2 cracked motor housings on unloading",
          estimatedLossAmount: 9600,
        },
      ],
      notes: "Dealer sent WhatsApp photos of 2 cracked housings; LR copy lacks damaged remark.",
    });
  }

  // 3. Hyderabad quotation comparison (900 kg)
  let hydShip = await ShipmentModel.findOne({ companyId, shipmentCode: "SH-HYD-03" });
  if (!hydShip) {
    hydShip = await ShipmentModel.create({
      companyId,
      shipmentCode: "SH-HYD-03",
      dealerId: hydDealer._id,
      dealerName: hydDealer.name,
      originCity: "Kolhapur",
      originState: "Maharashtra",
      destinationCity: "Hyderabad",
      destinationState: "Telangana",
      cargoDescription: "25 pumps",
      itemCount: 25,
      actualWeightKg: 900,
      status: "QUOTED",
    });

    await TransporterQuotationModel.create([
      {
        companyId,
        shipmentId: hydShip._id,
        transporterId: ganesh._id,
        pricingType: "PER_KG",
        ratePerKg: 9,
        doorDeliveryIncluded: true,
        loadingIncluded: true,
        gstIncluded: false,
        transitMinDays: 2,
        transitMaxDays: 3,
        source: "MANUAL",
      },
      {
        companyId,
        shipmentId: hydShip._id,
        transporterId: sai._id,
        pricingType: "FLAT",
        flatAmount: 7800,
        doorDeliveryIncluded: false,
        doorDeliveryCharge: null,
        loadingIncluded: true,
        gstIncluded: false,
        transitMinDays: 2,
        transitMaxDays: 3,
        notes: "door delivery extra",
        source: "WHATSAPP",
      },
      {
        companyId,
        shipmentId: hydShip._id,
        transporterId: om._id,
        pricingType: "PER_KG",
        ratePerKg: 8.5,
        minChargeableWeightKg: 1000,
        doorDeliveryIncluded: true,
        loadingIncluded: true,
        gstIncluded: false,
        transitMinDays: 2,
        transitMaxDays: 3,
        notes: "minimum charge 1 tonne",
        source: "MANUAL",
      },
    ]);
  }

  // 4. Indore urgent delivery ("before Saturday sale", leaving Wed, 3-4 din)
  let indoreShip = await ShipmentModel.findOne({ companyId, shipmentCode: "SH-IND-04" });
  if (!indoreShip) {
    // Anchor departure Wednesday and requiredBy Saturday (3 days after Wednesday)
    const wednesday = daysAhead(1);
    const saturday = new Date(wednesday.getTime() + 3 * 86_400_000);
    indoreShip = await ShipmentModel.create({
      companyId,
      shipmentCode: "SH-IND-04",
      dealerId: indoreDealer._id,
      dealerName: indoreDealer.name,
      originCity: "Kolhapur",
      originState: "Maharashtra",
      destinationCity: "Indore",
      destinationState: "Madhya Pradesh",
      cargoDescription: "12 motors",
      itemCount: 12,
      actualWeightKg: 480,
      status: "QUOTED",
      requiredByDate: saturday,
      requiredByStrictBefore: true,
      promisedDeliveryNote: "Dealer wants it before Saturday sale",
    });

    await TransporterQuotationModel.create({
      companyId,
      shipmentId: indoreShip._id,
      transporterId: sai._id,
      pricingType: "PER_KG",
      ratePerKg: 10,
      doorDeliveryIncluded: true,
      loadingIncluded: true,
      gstIncluded: false,
      departureDate: wednesday,
      transitMinDays: 3,
      transitMaxDays: 4,
      notes: "Only Sai Cargo runs Indore this week, leaving Wednesday, transit 3-4 din",
      source: "WHATSAPP",
    });
  }

  // 5. Belagavi 35 kg spare parts (missing quotes)
  const existingBel = await ShipmentModel.findOne({ companyId, shipmentCode: "SH-BEL-05" });
  if (!existingBel) {
    await ShipmentModel.create({
      companyId,
      shipmentCode: "SH-BEL-05",
      dealerId: belagaviDealer._id,
      dealerName: belagaviDealer.name,
      originCity: "Kolhapur",
      originState: "Maharashtra",
      destinationCity: "Belagavi",
      destinationState: "Karnataka",
      cargoDescription: "Spares box",
      itemCount: 1,
      actualWeightKg: 35,
      status: "DRAFT",
      promisedDeliveryNote: "Nobody quoted. Check courier vs part-load.",
    });
  }

  // 6. 42 Last-Quarter Freight Invoices (+ Prior Quarter baseline showing ~18% increase)
  const currentInvCount = await InvoiceModel.countDocuments({
    companyId,
    billingPeriod: "LAST_QUARTER",
  });
  if (currentInvCount === 0) {
    const invoicesToInsert = [];
    for (let i = 1; i <= 42; i++) {
      const hasGst = i % 3 !== 0;
      const base = 5200 + (i % 5) * 400;
      const isDuplicateLr = i === 14 || i === 29;
      const lrNumber = isDuplicateLr ? "GR-4409" : `LR-Q4-${String(i).padStart(3, "0")}`;
      const extraCharges =
        i === 21
          ? [{ label: "detention", amount: 1500, agreedTo: false }]
          : [];
      const gst = hasGst ? Math.round(base * 0.05) : 0;
      const extrasTotal = extraCharges.reduce((s, e) => s + e.amount, 0);
      invoicesToInsert.push({
        companyId,
        invoiceNumber: `INV-2026-${String(i).padStart(3, "0")}`,
        lrNumber,
        transporterId: i % 2 === 0 ? ganesh._id : sai._id,
        transporterName: i % 2 === 0 ? "Ganesh Roadlines" : "Sai Cargo",
        billingPeriod: "LAST_QUARTER",
        invoiceDate: daysAgo(15 + (i % 60)),
        billedBaseFreight: base,
        extraCharges,
        gstShown: hasGst,
        cgst: hasGst ? gst / 2 : null,
        sgst: hasGst ? gst / 2 : null,
        totalAmount: base + extrasTotal + gst,
        ocrConfidence: i === 33 ? 0.68 : 0.95,
        reviewStatus: "NEEDS_REVIEW",
      });
    }
    await InvoiceModel.insertMany(invoicesToInsert);

    // Prior quarter benchmark (~18% lower total)
    const priorTotal = Math.round(
      invoicesToInsert.reduce((s, x) => s + x.totalAmount, 0) / 1.18
    );
    await InvoiceModel.create({
      companyId,
      invoiceNumber: "INV-PRIOR-SUMMARY",
      lrNumber: "PRIOR-QTR-AGG",
      transporterName: "Prior Quarter Aggregate",
      billingPeriod: "PRIOR_QUARTER",
      billedBaseFreight: priorTotal,
      extraCharges: [],
      gstShown: true,
      cgst: 0,
      sgst: 0,
      totalAmount: priorTotal,
      ocrConfidence: 1,
      reviewStatus: "APPROVED",
    });
  }

  return {
    companyId: String(companyId),
    demoAccounts: [
      { email: "sunita@kolhapurpumps.demo", role: "DISPATCH_MANAGER" },
      { email: "owner@kolhapurpumps.demo", role: "COMPANY_OWNER" },
      { email: "ganesh@transporter.demo", role: "TRANSPORTER" },
      { email: "surat@dealer.demo", role: "DEALER" },
      { email: "other@punevalves.demo", role: "DISPATCH_MANAGER (Other Company)" },
    ],
  };
}
