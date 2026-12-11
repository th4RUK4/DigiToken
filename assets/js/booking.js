const booking = document.querySelector('#booking');
const date = document.querySelector('#date');
const slot = document.querySelector('#slot');
const errorMessage = document.querySelector('#error');
const today = new Date();
today.setMinutes(today.getMinutes() - today.getTimezoneOffset());
date.min = today.toISOString().slice(0, 10);
let selectedService;
let step;
let requestId = newTicketRequestId();

function showStep(next) {
    step = next;
    ['services', 'schedule', 'review', 'receipt'].forEach((id, index) => {
        document.getElementById(id).hidden = index + 1 !== step;
    });
    const heading = document.querySelector('#step-title');
    heading.textContent = ['Step 1 of 3 · Choose a service', 'Step 2 of 3 · Choose a time',
        'Step 3 of 3 · Review your visit', 'Booking confirmed'][step - 1];
    errorMessage.textContent = '';
    heading.focus();
}

booking.querySelectorAll('.service-card').forEach(button => {
    button.onclick = () => {
        selectedService = button.textContent;
        showStep(2);
    };
});
booking.querySelectorAll('[data-back-step]').forEach(button => {
    button.onclick = () => {
        requestId = newTicketRequestId();
        showStep(Number(button.dataset.backStep));
    };
});
booking.onsubmit = async event => {
    event.preventDefault();
    const appointment = date.value + 'T' + slot.value;
    if (new Date(appointment) <= new Date()) {
        showStep(2);
        errorMessage.textContent = 'Choose a future time.';
        return;
    }
    if (step === 2) {
        document.querySelector('#summary').textContent = [selectedService, date.value, slot.value].join(' · ');
        showStep(3);
        return;
    }
    const controls = booking.querySelectorAll('#review button');
    controls.forEach(button => { button.disabled = true; });
    try {
        const ticket = await issueTicket({ type: 'online', service: selectedService, appointment, requestId });
        document.querySelector('#ticket-number').textContent = 'Your ticket · ' + ticket.id;
        showStep(4);
    } catch (error) {
        errorMessage.textContent = error.message;
    } finally {
        controls.forEach(button => { button.disabled = false; });
    }
};
showStep(1);
