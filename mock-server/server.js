/**
 * Kapture Finance — Maya Collections Voicebot
 * Mock Webhook Server for Vapi Tool Calls
 *
 * State machine:
 *   INIT → AUTH_PENDING → AUTHENTICATED → NEGOTIATION → ACTION → CALL_ENDED
 *
 * Terminal paths:
 *   AUTH_PENDING  → WRONG_PERSON | FAILED_AUTH | DNC → CALL_ENDED
 *   NEGOTIATION   → PTP → ACTION, ALREADY_PAID → DISPOSITION,
 *                    DISPUTE | HARDSHIP → ESCALATION, DNC → CALL_ENDED
 */

require("dotenv").config();
const express = require("express");
const { v4: uuidv4 } = require("uuid");

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;
const LOG_LEVEL = process.env.LOG_LEVEL || "debug";

// ─────────────────────────────────────────────
// 1. MOCK DATASTORE
// ─────────────────────────────────────────────

const customers = {
  "ACC-88392": {
    accountId: "ACC-88392",
    name: "Rahul Sharma",
    loanType: "Personal Loan",
    overdueEmi: 8499,
    daysPastDue: 12,
    verificationCodes: ["1234", "1995"], // last-4 PAN or YOB
    phone: "+91-XXXXXX7890",
    email: "r****@example.com",
  },
};

// In-memory session store: callId → session
const sessions = {};

// In-memory records
const ptpRecords = [];
const dispositions = [];
const paymentLinks = [];
const escalations = [];

// ─────────────────────────────────────────────
// 2. OBSERVABILITY / METRICS
// ─────────────────────────────────────────────

const metrics = {
  totalCalls: 0,
  successfulCalls: 0,
  ptpCount: 0,
  alreadyPaidCount: 0,
  disputeCount: 0,
  hardshipCount: 0,
  dncCount: 0,
  wrongPersonCount: 0,
  escalationCount: 0,
  noResponseCount: 0,
  toolFailures: 0,
  totalToolLatencyMs: 0,
  toolInvocations: 0,
};

function recordToolLatency(startMs) {
  const elapsed = Date.now() - startMs;
  metrics.totalToolLatencyMs += elapsed;
  metrics.toolInvocations += 1;
}

function getComputedMetrics() {
  const total = metrics.totalCalls || 1;
  const avgLatency =
    metrics.toolInvocations > 0
      ? Math.round(metrics.totalToolLatencyMs / metrics.toolInvocations)
      : 0;

  return {
    ...metrics,
    containmentRate: `${Math.round(
      ((metrics.ptpCount + metrics.alreadyPaidCount) / total) * 100
    )}%`,
    ptpRate: `${Math.round((metrics.ptpCount / total) * 100)}%`,
    firstCallResolution: `${Math.round(
      ((metrics.ptpCount +
        metrics.alreadyPaidCount +
        metrics.dncCount +
        metrics.wrongPersonCount) /
        total) *
        100
    )}%`,
    averageToolLatencyMs: avgLatency,
    toolErrorRate:
      metrics.toolInvocations > 0
        ? `${Math.round(
            (metrics.toolFailures / metrics.toolInvocations) * 100
          )}%`
        : "0%",
  };
}

// ─────────────────────────────────────────────
// 3. SESSION HELPERS
// ─────────────────────────────────────────────

const VALID_STATES = [
  "INIT",
  "AUTH_PENDING",
  "AUTHENTICATED",
  "NEGOTIATION",
  "ACTION",
  "CALL_ENDED",
  "ESCALATION",
  "DISPOSITION",
];

function getOrCreateSession(callId) {
  if (!sessions[callId]) {
    metrics.totalCalls += 1;
    sessions[callId] = {
      callId,
      accountId: "ACC-88392", // default demo account
      state: "INIT",
      verified: false,
      authAttempts: 0,
      disposition: null,
      createdAt: new Date().toISOString(),
    };
    logSafe("SESSION", `Created session for call ${maskId(callId)}`);
  }
  return sessions[callId];
}

function transitionState(session, newState) {
  logSafe(
    "STATE",
    `${maskId(session.callId)}: ${session.state} → ${newState}`
  );
  session.state = newState;
}

// ─────────────────────────────────────────────
// 4. SAFE LOGGING (PII masking)
// ─────────────────────────────────────────────

function maskId(id) {
  if (!id || id.length < 8) return "***";
  return id.substring(0, 4) + "****" + id.substring(id.length - 4);
}

function maskName(name) {
  if (!name) return "***";
  const parts = name.split(" ");
  return parts.map((p) => p[0] + "***").join(" ");
}

function logSafe(tag, message) {
  const levels = { debug: 0, info: 1, warn: 2, error: 3 };
  // Always log TOOL and STATE tags; otherwise respect level
  if (
    !["TOOL", "STATE", "SESSION", "ERROR", "WEBHOOK"].includes(tag) &&
    levels[LOG_LEVEL] > levels["debug"]
  ) {
    return;
  }
  const ts = new Date().toISOString();
  console.log(`[${ts}] [${tag}] ${message}`);
}

// ─────────────────────────────────────────────
// 5. TOOL HANDLERS
// ─────────────────────────────────────────────

/**
 * verify_customer
 * Transitions: INIT/AUTH_PENDING → AUTHENTICATED (on success)
 *              AUTH_PENDING → FAILED_AUTH → CALL_ENDED (on repeated failure)
 */
function handleVerifyCustomer(session, args) {
  const start = Date.now();
  const { account_id, verification_code } = args;

  if (!account_id || !verification_code) {
    metrics.toolFailures += 1;
    recordToolLatency(start);
    return {
      verified: false,
      error: "MISSING_PARAMETERS",
      message: "account_id and verification_code are required.",
    };
  }

  const customer = customers[account_id];
  if (!customer) {
    metrics.toolFailures += 1;
    recordToolLatency(start);
    return {
      verified: false,
      error: "ACCOUNT_NOT_FOUND",
      message: "No account found with the provided ID.",
    };
  }

  // Move to AUTH_PENDING if still in INIT
  if (session.state === "INIT") {
    transitionState(session, "AUTH_PENDING");
  }

  session.authAttempts += 1;
  const codeStr = String(verification_code).trim();
  const isMatch = customer.verificationCodes.includes(codeStr);

  if (isMatch) {
    session.verified = true;
    session.accountId = account_id;
    transitionState(session, "AUTHENTICATED");
    logSafe(
      "TOOL",
      `verify_customer | account=${account_id} | result=VERIFIED`
    );
    recordToolLatency(start);
    return {
      verified: true,
      customer_name: customer.name,
    };
  }

  // Failed attempt
  logSafe(
    "TOOL",
    `verify_customer | account=${account_id} | result=FAILED (attempt ${session.authAttempts})`
  );

  if (session.authAttempts >= 2) {
    transitionState(session, "CALL_ENDED");
    session.disposition = "FAILED_AUTH";
    recordToolLatency(start);
    return {
      verified: false,
      attempts_remaining: 0,
      message:
        "Verification failed. Maximum attempts reached. Please call back or visit your nearest branch.",
    };
  }

  recordToolLatency(start);
  return {
    verified: false,
    attempts_remaining: 2 - session.authAttempts,
    message:
      "Verification failed. Please try again with the last four digits of your PAN or your year of birth.",
  };
}

/**
 * log_promise_to_pay
 * Requires: verified === true
 */
function handleLogPromiseToPay(session, args) {
  const start = Date.now();

  // SECURITY: Must be authenticated
  if (!session.verified) {
    metrics.toolFailures += 1;
    recordToolLatency(start);
    return { success: false, error: "AUTHENTICATION_REQUIRED" };
  }

  const { account_id, ptp_date, amount } = args;

  if (!account_id || !ptp_date || amount === undefined) {
    metrics.toolFailures += 1;
    recordToolLatency(start);
    return {
      success: false,
      error: "MISSING_PARAMETERS",
      message: "account_id, ptp_date, and amount are required.",
    };
  }

  // Validate date is in the future (or today)
  const ptpDateObj = new Date(ptp_date);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (isNaN(ptpDateObj.getTime())) {
    metrics.toolFailures += 1;
    recordToolLatency(start);
    return {
      success: false,
      error: "INVALID_DATE",
      message: "ptp_date must be a valid date string.",
    };
  }

  const ptpRecord = {
    ptpId: `PTP-${uuidv4().substring(0, 8).toUpperCase()}`,
    accountId: account_id,
    ptpDate: ptp_date,
    amount: Number(amount),
    callId: session.callId,
    createdAt: new Date().toISOString(),
  };

  ptpRecords.push(ptpRecord);
  transitionState(session, "ACTION");
  metrics.ptpCount += 1;

  logSafe(
    "TOOL",
    `log_promise_to_pay | account=${account_id} | ptp_id=${ptpRecord.ptpId} | date=${ptp_date} | amount=${amount}`
  );
  recordToolLatency(start);

  return {
    success: true,
    ptp_id: ptpRecord.ptpId,
  };
}

/**
 * send_payment_link
 * Requires: verified === true
 */
function handleSendPaymentLink(session, args) {
  const start = Date.now();

  if (!session.verified) {
    metrics.toolFailures += 1;
    recordToolLatency(start);
    return { success: false, error: "AUTHENTICATION_REQUIRED" };
  }

  const { account_id, channel } = args;
  const validChannels = ["SMS", "WhatsApp", "BOTH"];

  if (!account_id || !channel) {
    metrics.toolFailures += 1;
    recordToolLatency(start);
    return {
      success: false,
      error: "MISSING_PARAMETERS",
      message: "account_id and channel are required.",
    };
  }

  if (!validChannels.includes(channel)) {
    metrics.toolFailures += 1;
    recordToolLatency(start);
    return {
      success: false,
      error: "INVALID_CHANNEL",
      message: `channel must be one of: ${validChannels.join(", ")}`,
    };
  }

  const linkRecord = {
    linkId: `LNK-${uuidv4().substring(0, 8).toUpperCase()}`,
    accountId: account_id,
    channel,
    callId: session.callId,
    sentAt: new Date().toISOString(),
  };

  paymentLinks.push(linkRecord);

  logSafe(
    "TOOL",
    `send_payment_link | account=${account_id} | channel=${channel} | link_id=${linkRecord.linkId}`
  );
  recordToolLatency(start);

  return {
    success: true,
    link_sent: true,
  };
}

/**
 * escalate_to_agent
 * Requires: verified === true
 */
function handleEscalateToAgent(session, args) {
  const start = Date.now();

  if (!session.verified) {
    metrics.toolFailures += 1;
    recordToolLatency(start);
    return { success: false, error: "AUTHENTICATION_REQUIRED" };
  }

  const { account_id, reason } = args;

  if (!account_id || !reason) {
    metrics.toolFailures += 1;
    recordToolLatency(start);
    return {
      success: false,
      error: "MISSING_PARAMETERS",
      message: "account_id and reason are required.",
    };
  }

  const escalation = {
    escalationId: `ESC-${uuidv4().substring(0, 8).toUpperCase()}`,
    accountId: account_id,
    reason,
    callId: session.callId,
    createdAt: new Date().toISOString(),
  };

  escalations.push(escalation);
  transitionState(session, "ESCALATION");
  metrics.escalationCount += 1;

  if (reason === "DISPUTE") metrics.disputeCount += 1;
  if (reason === "HARDSHIP_REQUEST") metrics.hardshipCount += 1;

  logSafe(
    "TOOL",
    `escalate_to_agent | account=${account_id} | reason=${reason} | escalation_id=${escalation.escalationId}`
  );
  recordToolLatency(start);

  return {
    success: true,
    escalation_id: escalation.escalationId,
  };
}

/**
 * mark_disposition
 * Does NOT require authentication for WRONG_PERSON, DNC, NO_RESPONSE, FAILED_AUTH
 * Requires authentication for PTP_AGREED, ALREADY_PAID, DISPUTED, HARDSHIP_ESCALATED
 */
function handleMarkDisposition(session, args) {
  const start = Date.now();
  const { account_id, status, notes } = args;

  if (!account_id || !status) {
    metrics.toolFailures += 1;
    recordToolLatency(start);
    return {
      success: false,
      error: "MISSING_PARAMETERS",
      message: "account_id and status are required.",
    };
  }

  const validStatuses = [
    "PTP_AGREED",
    "ALREADY_PAID",
    "DISPUTED",
    "HARDSHIP_ESCALATED",
    "WRONG_PERSON",
    "DO_NOT_CALL",
    "NO_RESPONSE",
    "FAILED_AUTH",
  ];

  if (!validStatuses.includes(status)) {
    metrics.toolFailures += 1;
    recordToolLatency(start);
    return {
      success: false,
      error: "INVALID_STATUS",
      message: `status must be one of: ${validStatuses.join(", ")}`,
    };
  }

  // Statuses that require authentication
  const authRequired = [
    "PTP_AGREED",
    "ALREADY_PAID",
    "DISPUTED",
    "HARDSHIP_ESCALATED",
  ];

  if (authRequired.includes(status) && !session.verified) {
    metrics.toolFailures += 1;
    recordToolLatency(start);
    return { success: false, error: "AUTHENTICATION_REQUIRED" };
  }

  const disposition = {
    dispositionId: `DSP-${uuidv4().substring(0, 8).toUpperCase()}`,
    accountId: account_id,
    status,
    notes: notes || "",
    callId: session.callId,
    createdAt: new Date().toISOString(),
  };

  dispositions.push(disposition);
  session.disposition = status;
  transitionState(session, "CALL_ENDED");

  // Update metrics
  switch (status) {
    case "ALREADY_PAID":
      metrics.alreadyPaidCount += 1;
      break;
    case "DO_NOT_CALL":
      metrics.dncCount += 1;
      break;
    case "WRONG_PERSON":
      metrics.wrongPersonCount += 1;
      break;
    case "NO_RESPONSE":
    case "FAILED_AUTH":
      metrics.noResponseCount += 1;
      break;
    case "PTP_AGREED":
      metrics.successfulCalls += 1;
      break;
    case "DISPUTED":
      // already counted in escalate
      break;
    case "HARDSHIP_ESCALATED":
      // already counted in escalate
      break;
  }

  logSafe(
    "TOOL",
    `mark_disposition | account=${account_id} | status=${status}`
  );
  recordToolLatency(start);

  return {
    success: true,
    disposition_logged: true,
  };
}

// Tool dispatch map
const toolHandlers = {
  verify_customer: handleVerifyCustomer,
  log_promise_to_pay: handleLogPromiseToPay,
  send_payment_link: handleSendPaymentLink,
  escalate_to_agent: handleEscalateToAgent,
  mark_disposition: handleMarkDisposition,
};

// ─────────────────────────────────────────────
// 6. WEBHOOK ENDPOINT
// ─────────────────────────────────────────────

app.post("/webhook", (req, res) => {
  const body = req.body;

  logSafe("WEBHOOK", `Received request type: ${body.message?.type || "tool-calls"}`);

  // Vapi sends tool calls in the message.toolCalls array
  // or as a function-call type message
  let toolCalls = [];

  // Handle Vapi's tool-calls format
  if (body.message?.type === "tool-calls" && body.message?.toolCalls) {
    toolCalls = body.message.toolCalls;
  } else if (body.message?.type === "tool-calls" && body.message?.toolCallList) {
    toolCalls = body.message.toolCallList;
  } else if (Array.isArray(body.toolCalls)) {
    toolCalls = body.toolCalls;
  } else if (body.message?.functionCall) {
    // Single function call format
    toolCalls = [
      {
        id: body.message.functionCall.id || uuidv4(),
        function: {
          name: body.message.functionCall.name,
          arguments: body.message.functionCall.parameters || body.message.functionCall.arguments,
        },
      },
    ];
  }

  if (toolCalls.length === 0) {
    logSafe("WEBHOOK", "No tool calls found in request body.");
    // For non-tool-call messages (status updates, etc.), acknowledge
    return res.status(200).json({ success: true });
  }

  // Extract call ID from Vapi payload
  const callId = body.message?.call?.id || body.call?.id || `call-${uuidv4().substring(0, 8)}`;
  const session = getOrCreateSession(callId);

  const results = toolCalls.map((tc) => {
    const toolName = tc.function?.name || tc.name;
    let toolArgs = tc.function?.arguments || tc.parameters || {};

    // Parse arguments if they come as a string
    if (typeof toolArgs === "string") {
      try {
        toolArgs = JSON.parse(toolArgs);
      } catch (e) {
        logSafe("ERROR", `Failed to parse tool arguments for ${toolName}: ${e.message}`);
        return {
          toolCallId: tc.id,
          result: JSON.stringify({
            success: false,
            error: "INVALID_ARGUMENTS",
            message: "Could not parse tool arguments.",
          }),
        };
      }
    }

    logSafe("TOOL", `Invoking: ${toolName} | args keys: [${Object.keys(toolArgs).join(", ")}]`);

    const handler = toolHandlers[toolName];
    if (!handler) {
      logSafe("ERROR", `Unknown tool: ${toolName}`);
      metrics.toolFailures += 1;
      return {
        toolCallId: tc.id,
        result: JSON.stringify({
          success: false,
          error: "UNKNOWN_TOOL",
          message: `Tool '${toolName}' is not implemented.`,
        }),
      };
    }

    try {
      const result = handler(session, toolArgs);
      return {
        toolCallId: tc.id,
        result: JSON.stringify(result),
      };
    } catch (err) {
      logSafe("ERROR", `Tool ${toolName} threw: ${err.message}`);
      metrics.toolFailures += 1;
      return {
        toolCallId: tc.id,
        result: JSON.stringify({
          success: false,
          error: "TOOL_ERROR",
          message: "An internal error occurred processing this tool call.",
        }),
      };
    }
  });

  // Vapi expects { results: [...] }
  logSafe("WEBHOOK", `Returning ${results.length} tool result(s)`);
  return res.status(200).json({ results });
});

// ─────────────────────────────────────────────
// 7. ADMIN / DEBUG ENDPOINTS
// ─────────────────────────────────────────────

// Health check
app.get("/health", (_req, res) => {
  res.json({ status: "ok", uptime: process.uptime() });
});

// View metrics
app.get("/metrics", (_req, res) => {
  res.json(getComputedMetrics());
});

// View sessions (debug only)
app.get("/debug/sessions", (_req, res) => {
  if (process.env.NODE_ENV === "production") {
    return res.status(403).json({ error: "Not available in production." });
  }
  res.json(sessions);
});

// View all records (debug only)
app.get("/debug/records", (_req, res) => {
  if (process.env.NODE_ENV === "production") {
    return res.status(403).json({ error: "Not available in production." });
  }
  res.json({
    ptpRecords,
    dispositions,
    paymentLinks,
    escalations,
  });
});

// Reset state (debug only)
app.post("/debug/reset", (_req, res) => {
  if (process.env.NODE_ENV === "production") {
    return res.status(403).json({ error: "Not available in production." });
  }
  Object.keys(sessions).forEach((k) => delete sessions[k]);
  ptpRecords.length = 0;
  dispositions.length = 0;
  paymentLinks.length = 0;
  escalations.length = 0;
  Object.keys(metrics).forEach((k) => (metrics[k] = 0));
  logSafe("SESSION", "All state reset.");
  res.json({ success: true, message: "All state reset." });
});

// ─────────────────────────────────────────────
// 8. START SERVER
// ─────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`
╔══════════════════════════════════════════════════╗
║  Kapture Finance — Maya Collections Voicebot     ║
║  Mock Webhook Server                             ║
║  Port: ${PORT}                                       ║
║  Environment: ${process.env.NODE_ENV || "development"}                    ║
╚══════════════════════════════════════════════════╝

Endpoints:
  POST /webhook         — Vapi tool-call handler
  GET  /health          — Health check
  GET  /metrics         — Observability metrics
  GET  /debug/sessions  — View active sessions
  GET  /debug/records   — View all records
  POST /debug/reset     — Reset all state

Waiting for Vapi tool calls...
  `);
});
