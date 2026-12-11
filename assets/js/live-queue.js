function watchQueue(render) {
    const status = document.querySelector('#connection');
    const events = new EventSource('/api/events');
    let lastUpdated;
    events.addEventListener('queue-updated', event => {
        render(JSON.parse(event.data).tokens);
        lastUpdated = new Date().toLocaleTimeString();
        status.textContent = 'Live · Updated ' + lastUpdated;
    });
    events.onerror = () => {
        status.textContent = lastUpdated ? 'Reconnecting · Last updated ' + lastUpdated : 'Reconnecting to the queue…';
    };
}
