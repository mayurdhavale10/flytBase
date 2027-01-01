import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { loadLab } from './incident/lab';
import './styles.css';

void loadLab().then(() =>
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  ),
);
