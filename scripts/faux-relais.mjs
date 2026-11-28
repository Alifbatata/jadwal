#!/usr/bin/env node
/**
 * Un faux relais du direct, et son client, pour `eprouver-journal-caddy.mjs`. Node seul, sans
 * dépendance : il tourne dans un conteneur de l'image de Node, dans l'espace réseau du conteneur de
 * Caddy, à l'adresse où le bloc de site attend le relais.
 *
 *     node faux-relais.mjs serveur <hôte:port>
 *     node faux-relais.mjs client <adresse ws://…> <origine> <message> <pause en ms>
 *
 * **Le serveur** fait la poignée de main de la RFC 6455 et répond à chaque message texte par un
 * écho : le message reçu, l'origine que la requête portait, et l'adresse demandée. C'est ce qui
 * prouve, de l'autre côté de Caddy, que le premier message d'une liaison arrive au relais tel quel.
 * Il répond aux sondes (`ping`) et à la fermeture ; il ne sait rien d'autre, et n'a pas à en savoir
 * plus : ce qu'il éprouve, c'est Caddy, pas le relais.
 *
 * **Le client** ouvre une liaison, envoie un message, attend son écho, puis dit « premier écho » sur
 * sa sortie et attend la pause donnée : l'épreuve recharge Caddy pendant ce temps. Il renvoie
 * ensuite un second message et attend son écho. Il écrit ce qu'il a vu en une ligne JSON, et sort.
 */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

const [mode, ...args] = process.argv.slice(2);

/** Une trame texte, du serveur vers le client : jamais masquée (RFC 6455, 5.1). */
function trame(opcode, charge) {
	const longueur = charge.length;
	const entete =
		longueur < 126
			? Buffer.from([0x80 | opcode, longueur])
			: Buffer.from([0x80 | opcode, 126, longueur >> 8, longueur & 0xff]);
	return Buffer.concat([entete, charge]);
}

function serveur(adresse) {
	const [hote, port] = adresse.split(':');
	const http = createServer((_requete, reponse) => {
		reponse.writeHead(404).end();
	});
	http.on('upgrade', (requete, socket) => {
		const cle = requete.headers['sec-websocket-key'];
		const acceptation = createHash('sha1')
			.update(`${cle}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
			.digest('base64');
		socket.write(
			'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
				`Sec-WebSocket-Accept: ${acceptation}\r\n\r\n`
		);
		let tampon = Buffer.alloc(0);
		socket.on('error', () => undefined);
		socket.on('data', (morceau) => {
			tampon = Buffer.concat([tampon, morceau]);
			// Les trames du client sont masquées ; le client de Node n'en fragmente aucune ici.
			while (tampon.length >= 2) {
				const opcode = tampon[0] & 0x0f;
				let longueur = tampon[1] & 0x7f;
				let debut = 2;
				if (longueur === 126) {
					if (tampon.length < 4) return;
					longueur = tampon.readUInt16BE(2);
					debut = 4;
				} else if (longueur === 127) {
					if (tampon.length < 10) return;
					longueur = Number(tampon.readBigUInt64BE(2));
					debut = 10;
				}
				if (tampon.length < debut + 4 + longueur) return;
				const masque = tampon.subarray(debut, debut + 4);
				const charge = Buffer.from(tampon.subarray(debut + 4, debut + 4 + longueur));
				for (let i = 0; i < charge.length; i += 1) charge[i] ^= masque[i % 4];
				tampon = tampon.subarray(debut + 4 + longueur);
				if (opcode === 0x1) {
					const echo = JSON.stringify({
						message: charge.toString('utf8'),
						origine: requete.headers.origin ?? null,
						adresse: requete.url
					});
					socket.write(trame(0x1, Buffer.from(echo)));
				} else if (opcode === 0x9) {
					socket.write(trame(0xa, charge));
				} else if (opcode === 0x8) {
					socket.end(trame(0x8, charge));
				}
			}
		});
	});
	http.listen(Number(port), hote, () => process.stdout.write(`le faux relais écoute ${adresse}\n`));
}

async function client(adresse, origine, message, pause) {
	const vu = { ouverte: false, echos: [], fermeeAvantLaFin: false };
	const socket = new WebSocket(adresse, { headers: { origin: origine } });
	let fini = false;
	const attendreEcho = (combien) =>
		new Promise((resolue) => {
			const fin = Date.now() + 5000;
			const regarder = () => {
				if (vu.echos.length >= combien || Date.now() > fin || vu.fermeeAvantLaFin) resolue();
				else setTimeout(regarder, 20);
			};
			regarder();
		});
	socket.onmessage = (evenement) => vu.echos.push(JSON.parse(String(evenement.data)));
	socket.onclose = () => {
		if (!fini) vu.fermeeAvantLaFin = true;
	};
	socket.onerror = () => undefined;
	await new Promise((resolue) => {
		socket.onopen = () => {
			vu.ouverte = true;
			resolue();
		};
		setTimeout(resolue, 5000);
	});
	if (vu.ouverte) {
		socket.send(message);
		await attendreEcho(1);
		process.stdout.write('premier écho\n');
		await new Promise((resolue) => setTimeout(resolue, Number(pause)));
		if (!vu.fermeeAvantLaFin) {
			socket.send('second');
			await attendreEcho(2);
		}
	}
	fini = true;
	socket.close();
	await new Promise((resolue) => setTimeout(resolue, 200));
	process.stdout.write(`${JSON.stringify(vu)}\n`);
}

if (mode === 'serveur') serveur(args[0]);
else if (mode === 'client') await client(args[0], args[1], args[2], args[3]);
else {
	process.stderr.write(
		'usage : faux-relais.mjs serveur <hôte:port> | client <ws://…> <origine> <message> <pause>\n'
	);
	process.exit(2);
}
