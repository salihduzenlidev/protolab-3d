# ProtoLab 3D

**Build a circuit, write Arduino code and watch it come to life, right in your browser.**

**[▶ Try the live demo][(https://salihduzenlidev.github.io/protolab-3d/)](https://salihduzenlidev.github.io/protolab-3d/)**

ProtoLab 3D is a 2D/3D electronics and Arduino UNO simulator for students, beginners and makers. It lets you experiment with circuits without owning any hardware and without the risk of damaging a component. Everything runs on the client side with plain HTML, CSS and JavaScript: no installation, no account and no external libraries.

> The user interface is in Turkish.

## ✨ Features

### Circuit design
- Drag-and-drop components with pin-to-pin wiring
- Breadboard with power rails
- Automatic or manual wire colors
- Rotate, duplicate, delete, undo and redo
- Searchable, categorized and collapsible component panel

### 2D and 3D views
- Schematic editor and 3D preview shown side by side
- Rotatable and zoomable 3D scene with lighting, shadows and glowing LEDs
- Detailed Arduino UNO board with pin labels

### Code and debugging
- Built-in editor with line numbers and error checking
- Serial monitor with input, plus a live serial plotter
- Live signal scope
- Circuit inspector that warns about short circuits, reversed polarity and missing ground

### Interactive sensors
Click a sensor to open a slider and change distance, light, temperature or humidity while your code is running.

### Saving and sharing
- Save your own circuits and reload them from the preset list
- Restore your last session
- Export and import circuits as JSON
- Share a circuit and its code with a single link

## 🧩 Components

| Category | Parts |
|---|---|
| Light, sound and display | Red LED, green LED, RGB LED, piezo buzzer, I2C LCD 16x2 |
| Sensors | HC-SR04, LDR, TMP36, DHT11 |
| Circuit elements | Resistor, push button, potentiometer, 1N4007 diode, NPN transistor |
| Motors and power | Servo motor, DC motor, relay module, 9V battery |

## 📚 Example circuits

Start with an empty board or load one of these:

1. Blinking LED
2. RGB traffic light
3. Button-controlled LED
4. Potentiometer and servo
5. Motor speed control
6. Temperature-controlled fan
7. Automatic night lamp
8. RGB color cycle
9. Parking sensor
10. Smart barrier
11. 9V battery circuit (no code)
12. Diode direction test
13. Transistor motor control (PWM)
14. Lamp with relay
15. LCD hello and counter
16. DHT11 thermometer with LCD

## 🚀 Quick start

1. Open the [live demo][(https://salihduzenlidev.github.io/protolab-3d/)](https://salihduzenlidev.github.io/protolab-3d/) in Chrome or Edge.
2. Pick an example from **Hazır Devre Seç**, or drag parts onto the empty board.
3. Open **Arduino IDE**.
4. Press **Çalıştır** (Run) and watch the circuit respond.

### Sample sketch

Connect an LED with a resistor to pin 13, then run:

```cpp
void setup() {
  pinMode(13, OUTPUT);
}

void loop() {
  digitalWrite(13, HIGH);
  delay(500);
  digitalWrite(13, LOW);
  delay(500);
}
```

## ⌨️ Shortcuts

| Key | Action |
|---|---|
| `R` | Rotate selected component |
| `L` | Show or hide labels |
| `Delete` | Delete selection |
| `Ctrl + D` | Duplicate |
| `Ctrl + Z` / `Ctrl + Y` | Undo / redo |
| `Space` + drag | Pan the 2D view |

## 🛠️ How it works

The sketch is translated into JavaScript by a small custom compiler, then executed against a simulated board. The circuit is analyzed from its wire connections, and both views are drawn on HTML canvas elements.

Main files: `index.html`, `style.css` and `script.js`.

## ⚠️ Limitations

ProtoLab 3D is a learning tool, not a full hardware emulator.

- It runs a subset of Arduino C++; pointers, references, inheritance and templates are not supported
- Library support is limited to `Servo`, `LiquidCrystal_I2C` and `DHT`
- Integer overflow is not emulated
- Electrical behaviour is simplified, so verify your design before building it with real parts

## 👤 Author

**Salih Düzenli**
