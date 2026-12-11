const selector = document.querySelector('#tickets');
const message = document.querySelector('#wallet-message');
let snapshot = [];
let selectedId = localStorage.getItem('digitoken_ticket');
const ownerKey = id => localStorage.getItem('digitoken_owner_' + id);

async function ticketRequest(path, body) {
    const response = await fetch(path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    if (!response.ok) throw new Error((await response.json()).error || 'Please try again.');
    return response.json();
}

async function recover() {
    const link = new URLSearchParams(location.hash.slice(1));
    if (!link.has('key')) return;
    history.replaceState(null, '', location.pathname + location.search);
    try {
        const key = link.get('key');
        const { id } = await ticketRequest('/api/tickets/recover', { id: link.get('id'), ownerKey: key });
        localStorage.setItem('digitoken_owner_' + id, key);
        localStorage.setItem('digitoken_ticket', id);
        selectedId = id;
        message.textContent = 'Ticket added to this device.';
    } catch (error) { message.textContent = error.message; }
}

function renderWallet() {
    const mine = snapshot.filter(ticket => ownerKey(ticket.id) || ticket.id === localStorage.getItem('digitoken_ticket'));
    selector.replaceChildren(...mine.map(ticket => new Option(ticket.id + ' · ' + ticket.service + ' · ' + ticket.status, ticket.id)));
    const ticket = mine.find(item => item.id === selectedId) || mine.at(-1);
    selector.disabled = !ticket;
    document.querySelector('#ticket-id').textContent = ticket?.id || '';
    const key = ticket && ownerKey(ticket.id);
    document.querySelector('#check-in').hidden = !(key && location.search.includes('checkin=1') && ticket.status === 'scheduled' && !ticket.checkedInAt);
    document.querySelector('#manage').hidden = !(key && ticket.status === 'scheduled' && !ticket.checkedInAt);
    document.querySelector('#recovery').hidden = !key;
    if (key) {
        const url = new URL('dashboard.html', location.href);
        url.hash = new URLSearchParams({ id: ticket.id, key }).toString();
        document.querySelector('#recovery-link').value = url.href;
    }
    const status = document.querySelector('#ticket-status');
    if (!ticket) {
        status.textContent = 'No tickets on this device.';
        return;
    }
    selectedId = selector.value = ticket.id;
    const waiting = snapshot.filter(item => item.status === 'waiting');
    const states = {
        scheduled: (ticket.checkedInAt ? 'Arrived · ' : 'Booked · Scan the counter QR when you arrive · ') + ticket.appointment?.replace('T', ' at '),
        waiting: 'Waiting · Position ' + (waiting.indexOf(ticket) + 1),
        serving: 'Proceed to counter 1',
        completed: 'Visit completed',
        'no-show': 'Marked as no-show · Speak to staff'
    };
    status.textContent = states[ticket.status] || ticket.status;
}

selector.onchange = () => { selectedId = selector.value; renderWallet(); };
document.querySelector('#recovery-link').onclick = event => event.target.select();
document.querySelector('#check-in').onclick = async () => {
    try {
        await ticketRequest('/api/tokens/' + selectedId + '/check-in', { ownerKey: ownerKey(selectedId) });
        message.textContent = 'Checked in.';
    } catch (error) { message.textContent = error.message; }
};
recover().then(() => watchQueue(tokens => { snapshot = tokens; renderWallet(); }));

async function changeAppointment(action) {
    const id = selectedId;
    if (action === 'cancel' && !confirm('Cancel appointment ' + id + '?')) return;
    try {
        await ticketRequest('/api/tokens/' + id + '/' + action, {
            ownerKey: ownerKey(id), appointment: document.querySelector('#new-time').value
        });
        message.textContent = action === 'cancel' ? 'Appointment cancelled.' : 'New time confirmed.';
    } catch (error) { message.textContent = error.message; }
}
document.querySelector('#cancel').onclick = () => changeAppointment('cancel');
document.querySelector('#manage').onsubmit = event => { event.preventDefault(); changeAppointment('reschedule'); };
