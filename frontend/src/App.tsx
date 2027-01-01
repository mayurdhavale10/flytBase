import { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { JoinPage } from './incident/JoinPage';
import { Crashed } from './incident/Crashed';
import { LivePage } from './incident/LivePage';
import { loadCesium } from './load-cesium';

// Loaded only when opened, so people joining on a phone do not download the operator's pages.
const CockpitPage = lazy(() =>
  loadCesium()
    .then(() => import('./pages/CockpitPage'))
    .then((m) => ({ default: m.CockpitPage })),
);
const StartPage = lazy(() => import('./incident/StartPage').then((m) => ({ default: m.StartPage })));
const RecordPage = lazy(() => import('./incident/RecordPage').then((m) => ({ default: m.RecordPage })));

export function App() {
  return (
    <Crashed>
      <BrowserRouter>
        <Suspense fallback={null}>
          <Routes>
            <Route path="/" element={<CockpitPage />} />
            <Route path="/incidents" element={<StartPage />} />
            <Route path="/join" element={<JoinPage />} />
            <Route path="/incident" element={<LivePage />} />
            <Route path="/record/:id" element={<RecordPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </Crashed>
  );
}
