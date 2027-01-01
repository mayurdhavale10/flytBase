# Architecture

```mermaid
flowchart LR
  subgraph People
    O[Owner, laptop]
    R[Responders, phones]
    L[Latecomer]
  end

  subgraph Product
    UI[React app<br/>map, video, messages<br/>one freshness rule]
    API[Incident service<br/>checks who may see what]
    LOG[(Event log<br/>numbered, hash chained)]
    GATE[Video gate]
  end

  subgraph Kit[FlytBase starter kit]
    SIM[Drone simulator]
    VID[MediaMTX video]
    FAULT[Fault injection]
  end

  O & R & L --> UI
  UI <-->|live updates and actions| API
  API <--> LOG
  UI -->|asks for video| GATE --> VID
  SIM --> FAULT --> API

  subgraph Tester
    BROWSERS[Real browsers<br/>several people at once]
    DIARY[Diary of<br/>what each person did]
    JUDGE{Does the screen<br/>match the truth?}
    REPORT[Report: promise, steps,<br/>screenshots]
  end

  BROWSERS -->|uses it like a person| UI
  BROWSERS --> DIARY --> JUDGE
  BROWSERS -->|what the screen shows| JUDGE
  SIM -->|true position and battery| JUDGE
  CLIPS[Original video clips] --> JUDGE
  TILES[Map tile addresses] --> JUDGE
  JUDGE --> REPORT
```

The arrows into "Does the screen match the truth?" are the point of the design: the truth never comes from the
screen being tested.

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
