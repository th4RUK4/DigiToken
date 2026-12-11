function newTicketRequestId() {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function issueTicket(details) {
    const response = await fetch('/api/tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(details)
    });
    if (!response.ok) {
        throw new Error(response.status === 409 ? 'This slot was just booked. Choose another time.' : 'Couldn’t issue your ticket. Try again.');
    }
    const ticket = await response.json();
    localStorage.setItem('digitoken_ticket', ticket.id);
    return ticket;
}
