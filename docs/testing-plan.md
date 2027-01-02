# Testing plan: Live Incident Response

## Project links

Code on GitHub: <https://github.com/mayurdhavale10/flytBase>  
Design document (PDF, 2 pages): <https://github.com/mayurdhavale10/flytBase/blob/live-incident/docs/Design-Document.pdf>  
Full architecture diagram: <https://github.com/mayurdhavale10/flytBase/blob/live-incident/docs/flytbase.svg>  
Automatic test runs: <https://github.com/mayurdhavale10/flytBase/actions>

## Links to the running app

These work on the computer where the app is running. To start it, run this in the project folder: docker compose -f docker-compose.yml -f docker-compose.lab.yml up --build -d

Operator app (key: operator): <http://localhost:4010/incidents>  
Control panel for drones and faults: <http://localhost:4000/dashboard>  
Automatic test page (run "npm install" in the tester folder once, then "node demo/show.mjs" in the project folder): <http://localhost:4020>

## Part 1: Start and join

1. Open the [control panel](http://localhost:4000/dashboard). Click Reset.
2. Open the [operator app](http://localhost:4010/incidents). Type "Fire at warehouse 3" and your name, then click Start incident.
3. Click Invite, then Copy link.
4. Open an incognito window and paste the link. It should say "You are watching as Guest 1".
5. In that window, open Messages, type "Hose is ready" and click Send. Untick location and tap Fire. The guest becomes Fire 1.
6. Open the same link in another incognito window. Click "I am somebody else", then "Say who you are", untick location and tap Police. This person becomes Police 1.

## Part 2: Talk

1. Operator: type "Nobody enters the north side", tick Urgent and send it. The others get a red alert until they tap Got it.
2. Operator: tap Fire 1 next to "To" and send "Come to the gate". Fire sees it and Police does not.
3. Fire: share a photo. Everyone sees it.

## Part 3: Mark the map

1. Click Mark a place, tap the map, type "Gas clyinder" (wrong on purpose) and click Add for everyone.
2. Open Summary, click Edit, correct it to "Gas cylinder" and save. It changes on every screen.
3. Click Mark an area, tap four corners, choose No-go area and add it.
4. Click Move incident and tap a new spot. The old place stays on the map, faded.

## Part 4: Drones

1. In the [control panel](http://localhost:4000/dashboard), click Take off on Drone 1, and Land after about 15 seconds. It moves on every map.
2. In the Drones tab, click Drones 1, 2, 3 and 4. The name, video and battery change together.

## Part 5: Break things on purpose

Open Faults at the bottom of the [control panel](http://localhost:4000/dashboard). Click Clear all faults after each step.

1. Set Freeze to 20 and click it. The video stops saying Live.
2. Set Delay telemetry to 1500 and click it. The readings say Delayed.
3. Set Drop telemetry to 100, click it and wait 6 seconds. The readings say Stale.
4. Click Simulator offline. The app says the drone data is disconnected.

## Part 6: Lose the connection

1. In a terminal, run: docker stop live-incident-backend-1. Every window says "You are disconnected".
2. Fire: send "Fire is spreading". It says "Not sent yet".
3. Run: docker start live-incident-backend-1. Wait 15 seconds. The operator gets the message exactly once.

## Part 7: End the incident

1. Operator: click End incident and confirm. The others see "This incident has ended".
2. Open the invite link again. There is no way in.
3. Open the record. It says "Record checked: nothing has been changed."
4. Drag the slider. The map goes back in time.

## Part 8: Automatic test with a hidden bug

1. Close all app windows and click Clear all faults in the [control panel](http://localhost:4000/dashboard).
2. Open the [test page](http://localhost:4020) and click "Hide a bug and test".
3. Wait about 3 minutes without touching the app.
4. Read the verdict and the broken promise, then click "Open the envelope" to see which bug was hidden.
5. Scroll down to the full trial: 14 of 14 bugs found, and no false alarms in 3 healthy rounds.

## Part 9: Automatic test with no bug

1. In the project folder, run: cd tester
2. Then run: npm test
3. After about 3 minutes it should end with "HEALTHY: 36 of 36 promises kept". Do not run it at the same time as Part 8.

## Architecture diagram

![The problem, the product, losing signal and coming back, and the tester](flytbase.svg)
