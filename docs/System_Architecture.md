# System Architecture
## Kapture Finance — AI Collections Voicebot (Maya)

This document provides a technical walkthrough of the architecture, sequence of events, and security safeguards of the collections agent voice system.

---

### 1. High-Level Voice Pipeline
The diagram below details how streaming voice packets are processed in real time:

```mermaid
graph LR
    Customer([Customer Handset]) <--> |SIP/PSTN Telephony| Vapi[Vapi Voice Platform]
    
    subgraph Vapi Engine
        Vapi --> |Audio Streams| STT[Deepgram Nova-2 STT]
        STT --> |Text Tokens| LLM[OpenAI GPT-4o-mini]
        LLM --> |Structured JSON| TTS[ElevenLabs TTS]
    end
    
    LLM <--> |Webhook Tool Requests| Backend[Node.js Mock Webhook Server]
    Backend <--> |In-Memory CRM| Datastore[(Mock CRM Store)]
    
    TTS --> |Synthesized Voice| Vapi
```

---

### 2. Conversational Sequence Diagram (Demo Path 1: Successful PTP)
The workflow below illustrates the verification, authentication, state transition, and tool call logs for a successful payment agreement:

```mermaid
sequenceDiagram
    autonumber
    actor Customer as Rahul Sharma
    participant Vapi as Vapi Platform
    participant LLM as GPT-4o-mini
    participant Webhook as Mock Webhook Server
    
    Note over Vapi, Webhook: Call Initialized
    Webhook->>Webhook: Create Session (Call ID, verified = false, state = INIT)
    Vapi->>Customer: "Hello, this is Maya calling from Kapture Finance. Am I speaking with Rahul Sharma?"
    Customer->>Vapi: "Yes, this is Rahul."
    
    Note over Vapi, LLM: State transitioned to AUTH_PENDING
    LLM->>Vapi: "For security purposes, could you please confirm the last 4 digits of your PAN or birth year?"
    Vapi->>Customer: "For security purposes, could you please confirm..."
    Customer->>Vapi: "My verification code is 1234."
    
    LLM->>Webhook: verify_customer(account_id: "ACC-88392", verification_code: "1234")
    Note over Webhook: Validate code, set verified = true, state = AUTHENTICATED
    Webhook-->>LLM: {"verified": true, "customer_name": "Rahul Sharma"}
    
    Note over LLM: Safe to disclose debt details
    LLM->>Vapi: "Thank you for verifying, Rahul. Your personal loan EMI of ₹8,499 is overdue by 12 days. When can you pay?"
    Vapi->>Customer: "Thank you for verifying... When can you pay?"
    Customer->>Vapi: "I can pay this Friday."
    
    Note over LLM: Translate "Friday" to date "2026-08-14"
    LLM->>Webhook: log_promise_to_pay(account_id: "ACC-88392", ptp_date: "2026-08-14", amount: 8499)
    Webhook-->>LLM: {"success": true, "ptp_id": "PTP-A1B2C3D4"}
    
    LLM->>Webhook: send_payment_link(account_id: "ACC-88392", channel: "SMS")
    Webhook-->>LLM: {"success": true, "link_sent": true}
    
    LLM->>Webhook: mark_disposition(account_id: "ACC-88392", status: "PTP_AGREED", notes: "Customer committed to pay Friday")
    Webhook-->>LLM: {"success": true, "disposition_logged": true}
    
    LLM->>Vapi: "Thank you. I have recorded your commitment and sent the link. Have a nice day."
    Vapi->>Customer: "Thank you. I have recorded..."
    Note over Vapi, Customer: Connection terminated
```

---

### 3. Backend State transition Validation Logic
The backend enforces security by guarding actions. Below is the validation flowchart executed on every tool call request:

```mermaid
graph TD
    Request([Tool Call Request]) --> CheckTool{Is sensitive tool?}
    
    CheckTool -->|verify_customer / mark_disposition*| Execute[Process Tool Logic]
    CheckTool -->|log_promise_to_pay / send_payment_link / escalate_to_agent| CheckAuth{Is session.verified == true?}
    
    CheckAuth -->|Yes| Execute
    CheckAuth -->|No| Fail[Return AUTHENTICATION_REQUIRED]
    
    Execute --> Success[Return JSON Result]
    
    style Fail fill:#ffcccc,stroke:#ff0000,stroke-width:2px
    style Success fill:#ccffcc,stroke:#00cc00,stroke-width:2px
```
*\*Note: `mark_disposition` allows unauthenticated execution only for `WRONG_PERSON`, `FAILED_AUTH`, `DO_NOT_CALL`, and `NO_RESPONSE` dispositions. Statuses like `PTP_AGREED` and `ALREADY_PAID` require authentication.*
