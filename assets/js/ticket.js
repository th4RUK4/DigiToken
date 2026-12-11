function newTicketRequestId() {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

const pendingKeys = new Map();

async function issueTicket(details) {
    const ownerKey = pendingKeys.get(details.requestId) || newTicketRequestId();
    pendingKeys.set(details.requestId, ownerKey);
    const response = await fetch('/api/tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...details, ownerKey })
    });
    if (!response.ok) {
        throw new Error(response.status === 409 ? 'This slot was just booked. Choose another time.' : 'Couldn’t issue your ticket. Try again.');
    }
    const ticket = await response.json();
    const previous = localStorage.getItem('digitoken_ticket');
    if (previous && !localStorage.getItem('digitoken_owner_' + previous)) localStorage.setItem('digitoken_legacy_ticket', previous);
    localStorage.setItem('digitoken_ticket', ticket.id);
    localStorage.setItem('digitoken_owner_' + ticket.id, ownerKey);
    return ticket;
}
