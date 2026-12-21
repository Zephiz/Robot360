# Run once under the Field account. Only the server key is persisted.
# Pass the private IPv4 addresses used to open Field on this installation.
import datetime, ipaddress, os, sys
from cryptography import x509
from cryptography.hazmat.backends import default_backend
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID, ExtendedKeyUsageOID

ips = [ipaddress.IPv4Address(arg) for arg in sys.argv[1:]]
assert ips and all(ip.is_private for ip in ips)
os.chdir(os.path.expanduser('~/.robot360-field'))
os.umask(0o077)
now = datetime.datetime.utcnow()
def key():
    return ec.generate_private_key(ec.SECP256R1(), default_backend())
def subject(name):
    return x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
def base(k, name, days):
    return (x509.CertificateBuilder().subject_name(subject(name))
        .public_key(k.public_key()).serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(days=1))
        .not_valid_after(now + datetime.timedelta(days=days))
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(k.public_key()), False))
signer = key()
root = (base(signer, 'Robot360 Field M20 local only', 366)
    .issuer_name(subject('Robot360 Field M20 local only'))
    .add_extension(x509.BasicConstraints(ca=True,path_length=0),True)
    .add_extension(x509.KeyUsage(False,False,False,False,False,True,True,False,False),True)
    .add_extension(x509.NameConstraints([x509.IPAddress(ipaddress.ip_network(str(ip)+'/32')) for ip in ips],None),True)
    .sign(signer, hashes.SHA256(), default_backend()))
server = key()
cert = (base(server, str(ips[0]), 365).issuer_name(root.subject)
    .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(signer.public_key()),False)
    .add_extension(x509.BasicConstraints(ca=False,path_length=None),True)
    .add_extension(x509.KeyUsage(True,False,False,False,False,False,False,False,False),True)
    .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]),False)
    .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ip) for ip in ips]),False)
    .sign(signer,hashes.SHA256(), default_backend()))
del signer
with open('key.pem','xb') as out:
    out.write(server.private_bytes(serialization.Encoding.PEM,serialization.PrivateFormat.PKCS8,serialization.NoEncryption()))
for path, c in [('cert.pem',cert),('local-ca.pem',root)]:
    with open(path,'xb') as out:
        out.write(c.public_bytes(serialization.Encoding.PEM))
print("Server certificate expires", cert.not_valid_after, 'UTC')
