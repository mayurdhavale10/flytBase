# Architecture in full detail

Every number and name here comes from the code. For the short version see [architecture.md](architecture.md).

```mermaid
%%{init: {"theme":"base","themeVariables":{"clusterBkg":"#ffffff","clusterBorder":"#888888","lineColor":"#444444","fontSize":"17px"},"flowchart":{"wrappingWidth":620,"nodeSpacing":28,"rankSpacing":42}}}%%
flowchart TB
  subgraph PROBLEM["1 · THE PROBLEM: 2 a.m., a chemical storage site is on fire"]
    direction TB
    FIRE["<b>FIRE IN A WAREHOUSE, CHEMICAL TANKS NEARBY</b><br/>site security, drone team, fire crews, police, paramedics, gas utility, management<br/>half a dozen organizations, no shared system, phones on a weak network"]
    P1["<b>EVERYONE SEES ONLY THEIR PART</b><br/>“smoke near tank 3”, but which tank is tank 3?<br/>Answer: one shared live map, exact places and areas,<br/>joined by opening a link, no account and no typing"]
    P2["<b>THE BEST VIEW IS LOCKED AWAY</b><br/>the drone sees everything,<br/>only the operator's own staff can open Cockpit<br/>Answer: video and telemetry for everyone who joined"]
    P3["<b>OLD INFORMATION LOOKS LIVE</b><br/>a position from 30 s ago looks like now<br/>somebody walks the wrong way<br/>Answer: one freshness rule on every value"]
    P4["<b>SIGNAL DROPS, PEOPLE ARRIVE LATE</b><br/>messages are lost, orders are missed<br/>Answer: one numbered event log,<br/>an outbox, catch-up from the last event seen"]
    P5["<b>AFTERWARDS: WHO KNEW WHAT, WHEN?</b><br/>the accounts do not agree a week later<br/>Answer: a closed, read-only record<br/>that shows if it was changed"]
    FIRE --> P1 & P2 & P3 & P4 & P5
  end
  subgraph PRODUCT["2 · THE PRODUCT: Live Incident Response"]
    direction TB
    SCREENS["<b>SCREENS</b> · React 18, TypeScript, Vite, Zustand · nginx :4010<br/>/incidents · operator key, title, place on map<br/>/join#token · token stays in the URL fragment, never in server logs<br/>/incident · Summary, Drones, People, Messages, History, Urgent banner<br/>/record/:id · read only, time slider, search, filter by person<br/>Leaflet map · tiles x, y, z to zoom 20 · labels arranged once per frame"]
    CLIENT["<b>LIVE CLIENT</b> · live.ts, model.ts<br/>clock ping every 2 s, 4 s timeout · reconnect in 0.5 to 3 s<br/>server clock offset from the best round trip<br/>Outbox in sessionStorage · one action at a time, in order<br/>5 s ack timeout, then the same actionId again<br/>applyEvents() skips any seq already applied · also replays the record<br/>GPS fix every 2 s · volatile, never queued"]
    PLAYER["<b>VIDEO PLAYER</b> · video.ts, WebRTC<br/>requestVideoFrameCallback counts frames really shown<br/>not currentTime, which runs on a frozen stream<br/>no frame for 5 s: Stale · for 6 s: reconnect<br/>last picture kept, marked as old"]
    REST["<b>REST</b> · http.ts · Express 4, Node 20 · :4000<br/>operator: x-operator-key, constant time compare<br/>member: Bearer session token, one incident only<br/>POST /incidents, /join, /join/preview<br/>GET /incidents/:id/record<br/>photos: JPEG, PNG, WebP · 5 MB · content checked"]
    SOCKET["<b>SOCKET /incident</b> · socket.ts · socket.io 4.8<br/>auth {token, since: last seq seen}<br/>out: snapshot, event, telemetry, position, source, ended<br/>in: act with ack, position, clock<br/>ping 5 s, timeout 8 s · one room per incident"]
    GATE["<b>VIDEO GATE</b> · video-gate.ts<br/>checks the session, proxies the WHEP offer<br/>checks access again after the answer<br/>DELETEs video sessions on leave or end"]
    RULE["<b>SHARED RULE</b> · protocol/incident.ts<br/>freshness(), first match wins:<br/>1 Unavailable · source does not exist<br/>2 Disconnected · viewer or source offline<br/>3 Unavailable · no value yet<br/>4 Stale · nothing for over 5000 ms<br/>5 Delayed · arrived 800 ms late or more<br/>6 Live<br/>24 event types, 12 actions"]
    SERVICE["<b>INCIDENT SERVICE</b> · service.ts<br/>tokens: 24 random bytes, only SHA-256 hashes stored<br/>act(): key = participant + actionId · a repeat returns the first result<br/>owner-only rules decided here, not in the page<br/>audience: private events go only to sender and recipients<br/>ingest(): stamps server time before faults<br/>deliver(): counter per topic, older values ignored<br/>positions logged at most every 10 s, after 10 m"]
    FAULTS["<b>FAULT INJECTION</b> · starter kit<br/>socket: delay, drop, kick, refuse<br/>simulator: offline<br/>video: freeze, stutter, degrade, flicker"]
    DISK[("<b>DOCKER VOLUME</b> · one folder per incident<br/>events.jsonl · append only · written before anyone sees it<br/>seq, id, at, actor, type, data, audience, prevHash, hash<br/>hash = SHA-256 of the event with prevHash<br/>secrets.json · token hashes · temp file, then rename<br/>media/ · photos")]
    SIM["<b>SIMULATOR</b> · socket /sim, shared secret<br/>4 drones · tick 500 ms · fixed seed<br/>10 m/s, battery 0.1 % per second<br/>position, attitude, battery, flight status, alerts"]
    MTX["<b>MEDIAMTX</b> · WHEP :8889 · media :8189<br/>4 clips · 1280 x 720 · 25 fps<br/>drone n plays clip ((n-1) mod 4) + 1"]
    SCREENS -->|HTTP| REST
    SCREENS <--> CLIENT
    SCREENS --- PLAYER
    CLIENT <-->|"act, ack · only events after seq"| SOCKET
    PLAYER -->|"SDP offer, Bearer token"| GATE
    REST --> SERVICE
    SOCKET <--> SERVICE
    RULE -.- SERVICE
    GATE -->|WHEP| MTX
    SERVICE <--> DISK
    SIM -->|publish| FAULTS --> SERVICE
    MTX -.->|"WebRTC video"| PLAYER
  end
  subgraph SIGNAL["3 · LOSING SIGNAL AND COMING BACK"]
    direction LR
    S1["<b>1 CONNECTED</b><br/>connect {token, since: 0}<br/>snapshot with all events"]
    S2["<b>2 SIGNAL LOST</b><br/>clock ping gets no answer in 4 s<br/>every label says Disconnected"]
    S3["<b>3 RAVI WRITES ANYWAY</b><br/>“I am at the east gate”, actionId 7f3…<br/>kept in the outbox, shown as “Not sent yet”<br/>meanwhile Asha's message is stored as seq 42"]
    S4["<b>4 SIGNAL RETURNS</b><br/>connect {token, since: 41}<br/>snapshot with event 42 only"]
    S5["<b>5 DELIVERED ONCE</b><br/>outbox sends actionId 7f3…<br/>stored as seq 43, prevHash = hash of 42<br/>ack lost? same actionId returns seq 43, not a copy"]
    S1 --> S2 --> S3 --> S4 --> S5
  end
  subgraph TESTER["4 · THE TESTER: does not trust the screen"]
    direction TB
    HUNT["<b>BLIND TRIAL</b> · hunt.mjs<br/>refuses to start if a tester file mentions a bug or the switch<br/>shuffles 14 bugs and 3 healthy rounds, cryptographic random<br/>envelope = SHA-256 of bug name + nonce<br/>switches one secret bug on, or none<br/>opens the envelope only after the verdict is saved<br/>scoreboard.json, scoreboard.md"]
    RUN["<b>RUNNER</b> · run.mjs · separate process, told nothing<br/>same start: clear faults, reset simulator,<br/>fly Drone 1 until its battery is 92 %<br/>calm tests: 3 at once, each in its own incident<br/>storm tests: one at a time, faults that hit everybody"]
    CI["<b>GITHUB ACTIONS</b> · test.yml<br/>every push: typecheck, unit tests,<br/>then the whole tester<br/>by hand: one blind round<br/>report kept as an artifact"]
    ACTORS["<b>PEOPLE</b> · Playwright, real Chrome<br/>one browser context per person<br/>laptop 1366x800 · tablet 820x1180 · phone 390x844<br/>small phone 360x640 · sideways 844x390<br/>WebSocket proxy each: records every frame received,<br/>can cut one person's signal<br/>23 extra socket clients for the load test"]
    T1["<b>MAP</b><br/>tile x, y, z under the pin<br/>Web Mercator to latitude, longitude<br/>compared with GET /api/control/state<br/>8 m parked, 30 m flying"]
    T2["<b>VIDEO</b><br/>150 grey 16x9 pictures per clip<br/>9 live frames vote, 5 must agree<br/>160x90 pixel change proves movement"]
    T3["<b>LIVE DATA</b><br/>battery within 1.5, height within 4 m<br/>delay 1.5 s: Delayed<br/>drop 100 %: Stale<br/>simulator gone: Disconnected"]
    T4["<b>PEOPLE AND HISTORY</b><br/>diary: who did what, in order<br/>nothing missing, repeated<br/>or credited to someone else<br/>place seen within 3 s"]
    T5["<b>THE REST</b><br/>access: wrong, old, missing credentials<br/>load: 95 % within 1 s, 25 people<br/>layout: what is really on top<br/>axe: WCAG A and AA"]
    JUDGE{"Promise<br/>kept?"}
    RETRY["<b>AGAIN</b> in a brand<br/>new incident"]
    OUT["<b>EVIDENCE</b> · verdict.json, report.html<br/>promise, steps, expected, seen, every person's screen<br/>exit 0 HEALTHY · 1 BROKEN · 2 could not test<br/>failed once then passed: reported as unsure"]
    HUNT -->|"starts, clean environment"| RUN
    CI --> RUN
    RUN --> ACTORS
    ACTORS --> T1 & T2 & T3 & T4 & T5 --> JUDGE
    JUDGE -->|yes| OUT
    JUDGE -->|no| RETRY --> OUT
  end
  PROBLEM ==>|"decides what we build"| PRODUCT
  PRODUCT ==>|"how the log and outbox work together"| SIGNAL
  SIGNAL ==>|"the tester cuts one person's signal to check this"| TESTER
  classDef b text-align:left
  classDef red fill:#fde3e0,stroke:#b3261e,color:#111
  classDef amber fill:#fff3c9,stroke:#8a6100,color:#111
  classDef blue fill:#e1edfb,stroke:#1d5fa8,color:#111
  classDef grey fill:#eeeeee,stroke:#666666,color:#111
  classDef green fill:#e2f3e4,stroke:#2c7a37,color:#111
  class FIRE,P1,P2,P3,P4,P5 red
  class S1,S2,S3,S4,S5 amber
  class SCREENS,CLIENT,PLAYER,REST,SOCKET,GATE,RULE,SERVICE,DISK blue
  class SIM,FAULTS,MTX grey
  class HUNT,CI,RUN,ACTORS,T1,T2,T3,T4,T5,JUDGE,RETRY,OUT green
  class FIRE,P1,P2,P3,P4,P5,S1,S2,S3,S4,S5,SCREENS,CLIENT,PLAYER,REST,SOCKET,GATE,RULE,SERVICE,DISK,SIM,FAULTS,MTX,HUNT,CI,RUN,ACTORS,T1,T2,T3,T4,T5,RETRY,OUT b
```
