export class cssRender {
  constructor(Renderer, app) {
    this.app = app;
    this.config = Object.create(null);
    this.labels = new Set();
    this.cssRenderer = new Renderer();
    this.cssRenderer.setSize(app.width || app.el.clientWidth, app.height || app.el.clientHeight);
    this.cssRendererDomElement = this.cssRenderer.domElement;
    Object.assign(this.cssRendererDomElement.style, {
      position: 'absolute', inset: '0', pointerEvents: 'none', overflow: 'hidden',
    });
    app.el.appendChild(this.cssRendererDomElement);
  }

  add(option) {
    const labels = (Array.isArray(option) ? option : [option]).map((entry) => {
      const template = document.createElement('template');
      template.innerHTML = entry.element.trim();
      const element = template.content.firstElementChild;
      if (!element) throw new Error('园区标签内容为空');
      element.style.pointerEvents = 'auto';
      const label = new entry.cssObject(element);
      label.userData.isCss23D = true;
      label.position.set(...entry.position);
      label.name = entry.name;
      if (entry.scale) label.scale.set(...entry.scale);
      (entry.parent || this.app.scene).add(label);
      this.config[entry.name] = label;
      this.labels.add(label);
      return label;
    });
    return Array.isArray(option) ? labels : labels[0];
  }

  removeLabel(label) {
    if (label.element) {
      for (const element of [label.element, ...label.element.querySelectorAll('*')]) {
        element.onclick = null;
        element.onpointerdown = null;
        element.onpointerup = null;
        element.onmouseenter = null;
        element.onmouseleave = null;
      }
      label.element.remove();
    }
    label.removeFromParent();
    if (this.config[label.name] === label) delete this.config[label.name];
    this.labels.delete(label);
  }

  removeAll(parent, className) {
    for (const label of [...this.labels]) {
      let belongsToParent = !parent;
      for (let current = label.parent; current; current = current.parent) {
        if (current === parent) belongsToParent = true;
      }
      if (belongsToParent && (!className || label.element.classList.contains(className))) {
        this.removeLabel(label);
      }
    }
  }

  dispose() {
    this.removeAll();
    this.cssRendererDomElement.remove();
    this.config = Object.create(null);
  }
}
