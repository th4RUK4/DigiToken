const selector = document.querySelector('#tickets');
const message = document.querySelector('#wallet-message');
let snapshot = [];
let estimates = {};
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
    const mine = snapshot.filter(ticket => ownerKey(ticket.id) || ticket.id === localStorage.getItem('digitoken_ticket') || ticket.id === localStorage.getItem('digitoken_legacy_ticket'));
    notifyTurns(mine);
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
        serving: 'Proceed to counter ' + (ticket.counter || 1),
        completed: 'Visit completed',
        'no-show': 'Marked as no-show · Speak to staff'
    };
    status.textContent = states[ticket.status] || ticket.status;
    const estimate = estimates[ticket.id];
    if (ticket.status === 'waiting' && estimate) {
        status.textContent += estimate[1] === 0 ? ' · Estimated wait under a minute' :
            ' · Estimated wait ' + estimate.join('–') + ' min';
    }
}

selector.onchange = () => { selectedId = selector.value; renderWallet(); };
document.querySelector('#recovery-link').onclick = event => event.target.select();
document.querySelector('#check-in').onclick = async () => {
    try {
        await ticketRequest('/api/tokens/' + selectedId + '/check-in', { ownerKey: ownerKey(selectedId) });
        message.textContent = 'Checked in.';
    } catch (error) { message.textContent = error.message; }
};
recover().then(() => watchQueue((tokens, ranges) => { snapshot = tokens; estimates = ranges; renderWallet(); }));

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

const reminderButton = document.querySelector('#reminders');
function updateReminderButton() {
    const enabled = localStorage.getItem('queue_reminders') === 'on';
    reminderButton.textContent = enabled ? 'Turn reminders off' : 'Enable turn reminders';
    reminderButton.setAttribute('aria-pressed', String(enabled));
}
reminderButton.onclick = async () => {
    if (localStorage.getItem('queue_reminders') === 'on') {
        localStorage.removeItem('queue_reminders');
    } else {
        if (!('Notification' in window) || await Notification.requestPermission() !== 'granted') {
            message.textContent = 'Browser notifications are unavailable. Follow your ticket here.';
            return;
        }
        localStorage.setItem('queue_reminders', 'on');
        renderWallet();
    }
    updateReminderButton();
};
updateReminderButton();

function notifyTurns(tickets) {
    if (localStorage.getItem('queue_reminders') !== 'on' || window.Notification?.permission !== 'granted') return;
    const waiting = snapshot.filter(ticket => ticket.status === 'waiting');
    for (const ticket of tickets) {
        const ahead = waiting.indexOf(ticket);
        const near = ahead >= 0 && ahead <= 2;
        if (!near && ticket.status !== 'serving') continue;
        const counter = ticket.counter || 1;
        const text = near ? ahead + ' ahead of you. Please be ready.' : 'Please go to counter ' + counter + '.';
        const tag = ticket.id + '-' + (near ? 'near' : 'called-' + counter);
        if (localStorage.getItem('reminded_' + tag)) continue;
        try {
            new Notification(ticket.id, { body: text, tag });
        } catch {
            message.textContent = ticket.id + ' · ' + text;
        }
        localStorage.setItem('reminded_' + tag, '1');
    }
}
