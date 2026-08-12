# Maya — Kapture AI Collections Voice Agent 🤖📞

Maya is an AI-powered outbound voicebot designed for **Kapture Finance** to handle routine overdue-loan collection calls without requiring a human agent.

The project is designed around the assignment's core objective: authenticate the customer, protect sensitive debt information, understand payment intent, take the appropriate action, and record the final outcome.

---

## 1. What problem does it solve?
Normally, a collections team needs human agents to call customers who have overdue EMIs.

For example:
- **Customer:** Rahul Sharma
- **Loan:** Personal Loan
- **Overdue EMI:** ₹8,499
- **Days Past Due:** 12

Maya automatically calls Rahul and conducts the conversation. The important part is that Maya does not immediately reveal the loan or overdue amount. She first verifies Rahul's identity.

---

## 2. How the project works
The complete conversational pipeline is:

```
Customer <---> Outbound Call <---> Vapi Voice Platform <---> Deepgram STT (Nova-2)
                                                                 |
                                                                 v
                                                        GPT-4o-mini / Maya
                                                                 |
                                                                 v
                                                    State Machine & Intents
                                                                 |
                                                                 v
                                                        Backend Tools & Webhooks
                                                                 |
                                                                 v
                                                      Mock CRM Datastore
                                                                 |
                                                                 v
                                                      ElevenLabs TTS ---> Customer
```

The voice pipeline follows the standard `telephony → STT → orchestrator/LLM → TTS` architecture.

---

## 3. Maya's Conversation Flow

### Step 1 — Greeting
Maya calls:
> *"Hello, this is Maya calling from Kapture Finance. Am I speaking with Rahul Sharma?"*

At this point, Maya cannot reveal why she is calling.

### Step 2 — Authentication 🔐
Maya asks:
> *"For security purposes, could you please confirm the last four digits of your PAN or your year of birth?"*

Rahul provides: `1234` or `1995`.
Maya calls: `verify_customer()`.
The backend checks the database. If successful, it returns:
```json
{
  "verified": true
}
```
Only then does Maya move to the authenticated state. The transition is strictly locked behind a successful `verify_customer` response.

---

## 4. Pre-Authentication Debt Disclosure Protection
After successful authentication, Maya states the reason for the call:
> *"Thank you for verifying your identity. I'm calling regarding your Kapture Finance personal loan. An EMI of ₹8,499 is currently overdue by 12 days."*

Before authentication, she must not disclose:
- ₹8,499
- EMI
- Loan
- Overdue
- Debt
- Days past due

This enforces zero third-party debt disclosure and protects sensitive account information.

---

## 5. Intent Detection Matrix
Maya maps customer input into collection paths:

| Customer Input | Intent Resolved | Maya's Action |
|---|---|---|
| *"I'll pay Friday"* | `Promise_To_Pay` | Create Promise-to-Pay (PTP) |
| *"I already paid yesterday"* | `Already_Paid` | Ask for ref, write already-paid disposition |
| *"I can't pay right now"* | `Hardship_Claim` | Empathetic escalation to agent |
| *"The amount is wrong"* | `Dispute_Debt` | Route dispute to grievance / escalate |
| *"Stop calling me / Put me on DNC"* | `Request_DNC` | Log DNC and terminate call immediately |
| *"Rahul is not here"* | `Wrong_Person` | Verify availability, log wrong person, terminate |
| *Silence / No audio* | `Silence` | Retry once, log no response, terminate |
| *Abusive behavior* | `Hostile` | Provide warning, terminate call |

---

## 6. Actions & Resolutions

### Promise-to-Pay (PTP) 💰
When Rahul agrees to pay, Maya extracts:
- **PTP Date:** `2026-08-14` (e.g. "this Friday" relative to call date)
- **PTP Amount:** `8499`

She executes:
1. `log_promise_to_pay()` to save the commitment.
2. `send_payment_link()` to send the checkout link via SMS/WhatsApp.
3. `mark_disposition(status: "PTP_AGREED")` to close the record.

### Already Paid
When Rahul states payment was made, Maya does not argue:
1. She captures payment reference and date.
2. She calls `mark_disposition(status: "ALREADY_PAID", notes: "...")`.
3. She exits politely.

### Dispute
When Rahul disputes the debt, Maya routes it to a human team:
1. `escalate_to_agent(reason: "DISPUTE")`
2. `mark_disposition(status: "DISPUTED")`
3. Ends call.

### Financial Hardship
When Rahul expresses financial distress, Maya does not offer unauthorized discounts or waivers:
1. Responds empathetically.
2. `escalate_to_agent(reason: "HARDSHIP_REQUEST")`
3. `mark_disposition(status: "HARDSHIP_ESCALATED")`

### Do-Not-Call (DNC) 🚫
When Rahul opts out, collections stop immediately:
1. `mark_disposition(status: "DO_NOT_CALL")`
2. Exits call immediately.

---

## 7. Main State Machine
The core conversation flow is managed via backend session-state variables:

```
                 ┌──────────────┐
                 │     INIT     │
                 └──────┬───────┘
                        ↓
                 ┌──────────────┐
                 │ AUTH_PENDING │
                 └──────┬───────┘
                        │
              verify_customer()
                        │
                 ┌──────▼───────┐
                 │ AUTHENTICATED│
                 └──────┬───────┘
                        ↓
                 ┌──────────────┐
                 │ NEGOTIATION  │
                 └──────┬───────┘
                        │
        ┌───────────────┼────────────────┐
        ↓               ↓                ↓
       PTP         ALREADY_PAID       DISPUTE
        ↓               ↓                ↓
     ACTION        DISPOSITION       ESCALATION
        │               │                │
        └───────────────┴────────────────┘
                        ↓
                 ┌──────────────┐
                 │ CALL_ENDED   │
                 └──────────────┘
```

---

## 8. Technology Stack
- **Voice Platform:** Vapi
- **LLM Engine:** GPT-4o-mini (Temperature: `0.1` for deterministic compliance)
- **Speech-to-Text (STT):** Deepgram Nova-2
- **Text-to-Speech (TTS):** ElevenLabs
- **Webhook API Server:** Node.js + Express
- **Tunneling:** ngrok
- **Database:** Mock in-memory CRM store
- **Testing:** JSON evaluation framework

---

## 9. Quick Start Setup

### Run Webhook Server
```bash
cd mock-server
npm install
npm start
```
Server runs on port `3000` loading configuration from `mock-server/.env`.

### Local Tunnel
```bash
ngrok http 3000
```
Use the generated secure HTTPS forwarding address in Vapi assistant tool configurations.

### Admin/Debug Control Panel Endpoints
- **Health check:** `GET http://localhost:3000/health`
- **Observability metrics:** `GET http://localhost:3000/metrics`
- **Current sessions:** `GET http://localhost:3000/debug/sessions`
- **Database records:** `GET http://localhost:3000/debug/records`
- **Clear database:** `POST http://localhost:3000/debug/reset`

---

## 10. Final Submission Checklist
- [x] **State Verification Gate:** All sensitive tools blocked unless `session.verified === true`.
- [x] **Pre-Auth Safety:** Zero debt disclosure before verify_customer.
- [x] **Package Security:** Checked dependencies; zero vulnerabilities.
- [x] **Metrics Observability:** Exposed metrics endpoint calculates containment rate, FCR, PTP rate, and average latency.
