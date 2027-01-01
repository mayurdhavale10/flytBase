/** The production build expects Cesium as a global script. In development it is a normal import. */
export function loadCesium(): Promise<void> {
  if (!import.meta.env.PROD) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/cesium/Cesium.js';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('The 3D map could not be loaded'));
    document.head.append(script);
  });
}
