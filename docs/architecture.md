# Architecture

```mermaid
flowchart TB
  subgraph CLIENT["Browser: React 18, TypeScript, Vite, Zustand"]
    direction LR
    PAGES["Pages<br/>start, join, live, record"]
    MAP["Leaflet map<br/>drones, people, places"]
    STORE["Zustand store<br/>replays events into state"]
    OUTBOX["Outbox<br/>action IDs, retry after lost signal"]
    PLAYER["WebRTC player<br/>counts frames really shown"]
  end

  subgraph SERVER["Backend :4000: Node, Express, socket.io"]
    direction LR
    HTTP["REST API<br/>start, join, photos, record"]
    SOCK["Socket /incident<br/>snapshot, event, telemetry, position"]
    SVC["Incident service<br/>access checks, private messages,<br/>idempotent actions"]
    GATE["Video gate<br/>WHEP proxy, closes on leave or end"]
    FAULT["Fault injection<br/>delay, drop, kick, freeze"]
  end

  LOG[("Append-only JSONL log<br/>numbered, SHA-256 hash chain<br/>Docker volume")]
  SIM["Drone simulator<br/>4 drones, update every 500 ms"]
  MTX["MediaMTX :8889<br/>4 sample clips, WebRTC"]
  RULE["Shared protocol package<br/>types and freshness rule:<br/>Delayed at 800 ms, Stale after 5 s"]

  PAGES -->|"HTTP, session token"| HTTP --> SVC
  OUTBOX -->|"act, acknowledged"| SOCK
  SOCK -->|"only events after the last one seen"| STORE --> MAP
  SOCK <--> SVC
  SVC <--> LOG
  PLAYER -->|"WHEP offer, session token"| GATE --> MTX
  MTX -.->|"video"| PLAYER
  SIM -->|"socket /sim"| FAULT --> SVC
  RULE -.-> STORE
  RULE -.-> SVC
```

## How the tester decides

```mermaid
flowchart LR
  subgraph RUN["Tester: Playwright and Chrome, a separate process"]
    direction TB
    PEOPLE["Separate browser sessions<br/>laptop, phones, tablet, latecomer"]
    DIARY["Diary of every action"]
    WIRE["Everything each device received<br/>over the socket"]
    CUT["Cuts one person's signal"]
  end

  APP["Product under test"]

  subgraph TRUTH["Truth from outside the screen"]
    direction TB
    STATE["Simulator state API<br/>position, height, battery"]
    TILES["Map tile x, y, z<br/>gives the real latitude, longitude"]
    CLIPS["150 pictures per original clip<br/>9 live frames vote"]
  end

  JUDGE{"Does the screen<br/>match the truth?"}
  AGAIN["Repeat in a<br/>new incident"]
  REPORT["verdict.json, report.html<br/>promise, steps, screenshots"]

  PEOPLE <-->|"clicks, taps, types, reads"| APP
  CUT --> APP
  PEOPLE --> DIARY --> JUDGE
  PEOPLE --> WIRE --> JUDGE
  STATE & TILES & CLIPS --> JUDGE
  JUDGE -->|no| AGAIN --> REPORT
  JUDGE -->|yes| REPORT
```

The truth never comes from the screen being tested.

## The blind trial

```mermaid
sequenceDiagram
  participant H as Hunt script
  participant P as Product
  participant T as Tester
  H->>H: shuffle 14 bugs and 3 healthy rounds
  H->>P: switch one on, in secret
  H->>H: seal its name as a hash
  H->>T: start, and say nothing
  T->>P: use it as several people
  T-->>H: HEALTHY or BROKEN, with evidence
  H->>H: save the verdict, then open the envelope
```
