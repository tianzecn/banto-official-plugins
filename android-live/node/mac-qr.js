// Renders a QR code with macOS Core Image and prints it as base64 PNG.
// Usage: osascript -l JavaScript mac-qr.js <text>
ObjC.import('CoreImage');
ObjC.import('AppKit');

function run(argv) {
  const data = $(argv[0]).dataUsingEncoding($.NSUTF8StringEncoding);
  const filter = $.CIFilter.filterWithName('CIQRCodeGenerator');
  filter.setValueForKey(data, 'inputMessage');
  filter.setValueForKey($('M'), 'inputCorrectionLevel');
  // Integer scaling keeps the modules sharp; the viewer scales it down with pixelated rendering.
  const image = filter.outputImage.imageByApplyingTransform($.CGAffineTransformMakeScale(8, 8));
  const rep = $.NSBitmapImageRep.alloc.initWithCIImage(image);
  const png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $());
  return png.base64EncodedStringWithOptions(0).js;
}
