# High-Level Design (HLD) Document
## Kapture Finance — AI Collections Voicebot (Maya)

---

### Section 1: Pipeline & Latency Budget
The Maya voice bot orchestrates outbound calling, speech recognition, intent resolution, and synthesis using a state-of-the-art voice pipeline:

```mermaid
graph LR
    Customer([Customer Handset]) <--> |PSTN / SIP| Vapi[Vapi Engine]
    Vapi --> |Raw Audio Stream| STT[Deepgram Nova-2 STT]
    STT --> |Transcribed Text| LLM[GPT-4o / GPT-4o-mini]
    LLM --> |Tool Calls / Webhooks| Webhook[Mock Webhook Server]
    Webhook --> |JSON Output| LLM
    LLM --> |Response Text| TTS[Cartesia / ElevenLabs]
    TTS --> |Synthesized Voice| Vapi
```

To maintain conversational naturalness, a strict **1.2 seconds end-to-end latency budget** is established:

| Hop | Component | Target Latency | Description |
|---|---|---|---|
| 1 | **Telephony & STT** | ~200ms | Audio capture and transcription via Deepgram Nova-2 |
| 2 | **Orchestrator / LLM** | ~400ms | Prompt evaluation and first token generation |
| 3 | **TTS Synthesis** | ~300ms | Text conversion to streaming speech audio |
| 4 | **Network & Webhook API** | ~200ms | Route execution and session state update |
| | **Total E2E Budget** | **< 1.2 seconds** | Round-trip response latency |

---

### Section 2: State Machine
The conversational flow is strictly governed by a backend-controlled state machine to prevent LLM prompt-bypass:

```mermaid
stateDiagram-v2
    [*] --> INIT
    INIT --> AUTH_PENDING : Customer confirms name
    INIT --> CALL_ENDED : Third party / Wrong person
    
    state AUTH_PENDING {
        [*] --> AskPasscode
        AskPasscode --> verify_customer
    }
    
    AUTH_PENDING --> AUTHENTICATED : verify_customer returns verified = true
    AUTH_PENDING --> CALL_ENDED : 2 failed auth attempts or DNC
    
    state AUTHENTICATED {
        [*] --> RevealDebt
        RevealDebt --> NEGOTIATION
    }
    
    state NEGOTIATION {
        [*] --> ProcessIntents
        ProcessIntents --> PTP_COLLECTED : Promise-to-Pay secured
        ProcessIntents --> ESCALATED : Dispute / Hardship / Callback
        ProcessIntents --> CALL_ENDED : DNC / Wrong Person
    }
    
    PTP_COLLECTED --> CALL_ENDED : send_payment_link & mark_disposition
    ESCALATED --> CALL_ENDED : mark_disposition
    CALL_ENDED --> [*]
```

#### State Enforcement Rules:
- **Strict Verification Gate:** Transitions out of `AUTH_PENDING` to `AUTHENTICATED` are strictly locked behind the successful return of `verify_customer(verified: true)`. 
- **Bypass Protection:** Any sensitive API calls (`log_promise_to_pay`, `send_payment_link`, `escalate_to_agent`) sent while session is not verified are blocked at the webhook validation layer.

---

### Section 3: Intents & Entities Table
The LLM orchestrator parses user phrases into discrete intents and structures them into entities:

| Intent Name | Description | Example Customer Input | Target State / Tool |
|---|---|---|---|
| **Confirm_Identity** | Confirms identity or availability | "Yes, I am Rahul Sharma." | Transition to `AUTH_PENDING` |
| **Promise_To_Pay** | Agrees to future payment | "I will pay the full amount this Friday." | `PTP_COLLECTED` / `log_promise_to_pay` |
| **Already_Paid** | Claims debt has been cleared | "I cleared this payment yesterday via UPI." | `CALL_ENDED` / `mark_disposition(ALREADY_PAID)` |
| **Hardship_Claim** | Indicates financial distress | "I lost my job due to medical emergency." | `ESCALATED` / `escalate_to_agent(HARDSHIP_REQUEST)` |
| **Dispute_Debt** | Denies loan validity or amount | "I don't recognize this credit card / loan amount." | `ESCALATED` / `escalate_to_agent(DISPUTE)` |
| **Request_DNC** | Requests communication removal | "Do not call me again. Put me on DNC." | `CALL_ENDED` / `mark_disposition(DO_NOT_CALL)` |
| **Wrong_Person** | Person is not target customer | "This is wrong number. No Rahul here." | `CALL_ENDED` / `mark_disposition(WRONG_PERSON)` |

#### Parsed Entities:
- `PTP_Date` (ISO-8601 string, e.g. `"2026-08-14"`)
- `PTP_Amount` (Numeric value, e.g. `8499`)
- `Hardship_Reason` (Free text string)
- `Verification_Code` (4-digit code provided by user)

---

### Section 4: Tool / API Specifications
The mock server webhook handles five primary tools defined in JSON format for the voice orchestrator:

#### 1. `verify_customer`
- **Input:** `{ account_id: "string", verification_code: "string" }`
- **Output:** `{ verified: boolean, customer_name: "string" }`

#### 2. `log_promise_to_pay`
- **Input:** `{ account_id: "string", ptp_date: "string", amount: number }`
- **Output:** `{ success: boolean, ptp_id: "string" }`

#### 3. `send_payment_link`
- **Input:** `{ account_id: "string", channel: "SMS" | "WhatsApp" | "BOTH" }`
- **Output:** `{ success: boolean, link_sent: boolean }`

#### 4. `escalate_to_agent`
- **Input:** `{ account_id: "string", reason: "DISPUTE" | "HARDSHIP_REQUEST" }`
- **Output:** `{ success: boolean, escalation_id: "string" }`

#### 5. `mark_disposition`
- **Input:** `{ account_id: "string", status: "string", notes: "string" }`
- **Output:** `{ success: boolean, disposition_logged: boolean }`

---

### Section 5: Auth & Data Safety Protocols
- **Pre-Authentication Block:** Under no circumstances will Maya state words like "overdue", "loan", "EMI", "amount", "₹8,499", or "Kapture Finance debt" until identity is confirmed.
- **Third-Party Defense:** If a spouse or colleague picks up, Maya does not disclose the collection context. She asks for availability or ends the call gracefully.
- **PII Masking:** Console logs mask sensitive strings (`Rahul S****` and `ACC-88***`).

---

### Section 6: Compliance & Guardrails
- **RBI Fair Practice Compliance:** Outbound calling is strictly limited to the hours of **08:00 AM – 07:00 PM** local time.
- **Waiver Guardrails:** Maya has **no authority** to propose waivers, settlement discounts, or write-offs. Unauthorized waiver proposals are strictly prohibited to prevent hallucination.
- **Immediate DNC Action:** Once opt-out intent is detected, collections negotiation ceases immediately. Maya logs the status and drops the call.

---

### Section 7: Edge Cases Matrix
We enforce strict operational patterns for deviations:

| Edge Case Scenario | Agent Action | Target Disposition |
|---|---|---|
| **Abusive/Hostile Customer** | Provide 1 calm warning ("I'll keep this brief and respectful"). If abuse continues, hang up. | `NO_RESPONSE` / `FAILED` |
| **Silence / Voicemail** | Offer 2 re-prompts ("Hello, are you there?"). If silence persists, terminate. | `NO_RESPONSE` / `NO_INPUT` |
| **Language Switch** | Seamlessly translate between English and Hindi/Hinglish without losing session auth state. | Retained state status |
| **Already Paid** | Ask for reference code and payment date. Log details without forcing another transaction. | `ALREADY_PAID` |

---

### Section 8: Observability Metrics
To monitor and iterate the outbound bot, we log and track:

1. **Containment Rate:** `%` of call logs resolved without active human agent routing (PTP, Already Paid, DNC, Wrong Person).
2. **PTP Rate:** `%` of verified customer connections ending in a logged Promise-to-Pay.
3. **First Call Resolution (FCR):** `%` of connections completing with a final status.
4. **Tool Error Rate:** Tracking webhook timeouts or execution failures to prevent dropped logs.
5. **Call Drop Rate:** Percentage of calls disconnected mid-negotiation.
6. **Average Latency:** Monitoring API round-trip times to maintain the $< 1.2\text{s}$ user response budget.
