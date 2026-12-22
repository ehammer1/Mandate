// SPDX-License-Identifier: Apache-2.0
pragma solidity 0.8.24;

import {ISemaphore} from "@semaphore-protocol/contracts/interfaces/ISemaphore.sol";

interface IRefundVote {
    function castBallot(uint256 id, ISemaphore.SemaphoreProof calldata b) external;
}

/**
 * @title BallotRefunds
 * @notice A community fund that pays back whoever delivers a ballot, so anyone can run a relayer
 *         (a library, a civic group, a volunteer at home) without paying for it themselves, and
 *         no single relayer is needed. Voters never pay anything.
 *
 *   - Anyone may fund it (send ETH to it).
 *   - Anyone may deliver a ballot through `cast`: the ballot goes to the voting contract exactly
 *     as given, at once (this contract never holds, delays or reorders ballots), and the sender
 *     is paid back the fee it spent, up to the limits below.
 *   - When the fund is empty, or a limit is reached, the ballot is still delivered: only the
 *     refund is skipped. A refund can never stop a ballot.
 *   - The ballot's own proof is the authorisation, as always; this contract adds nothing to it.
 *
 * Limits (set by the owner, normally the council): the highest gas price repaid, the most paid
 * for one ballot, and how many ballots per voter per poll are repaid (changing a vote is
 * repaid too, a few times, so voters who change their mind under pressure aren't the ones
 * left without a relayer).
 */
contract BallotRefunds {
    /// Gas spent outside the measured part (the transaction itself, its data and the payment), roughly.
    uint256 public constant OVERHEAD_GAS = 45_000;

    IRefundVote public immutable vote;
    address public owner;
    uint256 public maxGasPrice; // wei per gas
    uint256 public maxRefund; // wei per ballot, including `extraPerBallot`
    uint256 public extraPerBallot; // wei per ballot on top of gas (e.g. a rollup's data fee)
    uint8 public refundsPerVoter; // per poll

    /// poll => one-time code => ballots repaid
    mapping(uint256 => mapping(uint256 => uint8)) public refunded;

    bool private _busy;

    event Funded(address indexed from, uint256 amount);
    event Refunded(uint256 indexed pollId, address indexed relayer, uint256 amount);
    event RefundSkipped(uint256 indexed pollId, address indexed relayer, uint8 reason); // 1 limit per voter, 2 fund empty, 3 payment refused
    event LimitsSet(uint256 maxGasPrice, uint256 maxRefund, uint256 extraPerBallot, uint8 refundsPerVoter);
    event Withdrawn(address indexed to, uint256 amount);
    event OwnerSet(address indexed owner);

    error NotOwner();
    error Busy();
    error ZeroAddress();
    error TransferFailed();

    constructor(address vote_, address owner_, uint256 maxGasPrice_, uint256 maxRefund_, uint256 extraPerBallot_, uint8 refundsPerVoter_) {
        if (vote_ == address(0) || owner_ == address(0)) revert ZeroAddress();
        vote = IRefundVote(vote_);
        owner = owner_;
        _setLimits(maxGasPrice_, maxRefund_, extraPerBallot_, refundsPerVoter_);
        emit OwnerSet(owner_);
    }

    receive() external payable {
        emit Funded(msg.sender, msg.value);
    }

    /// @notice Deliver a ballot to the voting contract, and be paid back for it from the fund.
    function cast(uint256 pollId, ISemaphore.SemaphoreProof calldata b) external {
        if (_busy) revert Busy();
        _busy = true;
        uint256 start = gasleft();
        vote.castBallot(pollId, b); // reverts as the voting contract does: nothing is paid for a refused ballot

        uint8 n = refunded[pollId][b.nullifier];
        if (n >= refundsPerVoter) {
            emit RefundSkipped(pollId, msg.sender, 1);
        } else {
            refunded[pollId][b.nullifier] = n + 1; // before measuring, so its cost is counted
            uint256 price = tx.gasprice < maxGasPrice ? tx.gasprice : maxGasPrice;
            uint256 amount = (start - gasleft() + OVERHEAD_GAS) * price + extraPerBallot;
            if (amount > maxRefund) amount = maxRefund;
            if (amount > address(this).balance) {
                refunded[pollId][b.nullifier] = n;
                emit RefundSkipped(pollId, msg.sender, 2);
            } else {
                (bool ok, ) = payable(msg.sender).call{value: amount, gas: 10_000}("");
                if (ok) {
                    emit Refunded(pollId, msg.sender, amount);
                } else {
                    refunded[pollId][b.nullifier] = n;
                    emit RefundSkipped(pollId, msg.sender, 3);
                }
            }
        }
        _busy = false;
    }

    function setLimits(uint256 maxGasPrice_, uint256 maxRefund_, uint256 extraPerBallot_, uint8 refundsPerVoter_) external {
        if (msg.sender != owner) revert NotOwner();
        _setLimits(maxGasPrice_, maxRefund_, extraPerBallot_, refundsPerVoter_);
    }

    /// @notice The owner can move unused money out (for example to a new fund).
    function withdraw(address payable to, uint256 amount) external {
        if (msg.sender != owner) revert NotOwner();
        if (to == address(0)) revert ZeroAddress();
        (bool ok, ) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit Withdrawn(to, amount);
    }

    function setOwner(address next) external {
        if (msg.sender != owner) revert NotOwner();
        if (next == address(0)) revert ZeroAddress();
        owner = next;
        emit OwnerSet(next);
    }

    function _setLimits(uint256 maxGasPrice_, uint256 maxRefund_, uint256 extraPerBallot_, uint8 refundsPerVoter_) private {
        maxGasPrice = maxGasPrice_;
        maxRefund = maxRefund_;
        extraPerBallot = extraPerBallot_;
        refundsPerVoter = refundsPerVoter_;
        emit LimitsSet(maxGasPrice_, maxRefund_, extraPerBallot_, refundsPerVoter_);
    }
}
