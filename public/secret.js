// Secret: up up down down right right left left
const code = ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown',
              'ArrowRight', 'ArrowRight', 'ArrowLeft', 'ArrowLeft'];
let pos = 0;

document.addEventListener('keydown', (e) => {
  if (e.key === code[pos]) {
    pos += 1;
    if (pos === code.length) {
      window.location.href = '/secret/';
    }
  } else if (e.key === 'ArrowUp' && pos === 2) {
    // An extra Up press keeps the sequence going
  } else {
    pos = e.key === code[0] ? 1 : 0;
  }
});