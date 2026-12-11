function watchQueue(render) {
    const status = document.querySelector('#connection');
    const events = new EventSource('/api/events');
    let lastUpdated;
    events.addEventListener('queue-updated', event => {
        const snapshot = JSON.parse(event.data);
        render(snapshot.tokens, snapshot.estimates || {});
        lastUpdated = new Date().toLocaleTimeString();
        status.textContent = 'Live · Updated ' + lastUpdated;
    });
    events.onerror = () => {
        status.textContent = lastUpdated ? 'Reconnecting · Last updated ' + lastUpdated : 'Reconnecting to the queue…';
    };
}
